import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const actor = '00000000-0000-0000-0000-000000000001'
const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4'

// Baza po migracjach 085, 086 i 088 (konfiguracja etykiet na automacie).
async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${actor}','admin',true,null);
    CREATE TYPE audit_action AS ENUM ('config_change');
    CREATE TABLE audit_logs(user_id uuid, action audit_action, table_name text, record_id uuid, old_values jsonb, new_values jsonb);
    CREATE TABLE shifts(id uuid PRIMARY KEY);
    CREATE SEQUENCE production_job_seq START 1;
    CREATE TABLE machines(id uuid PRIMARY KEY, code text);
    INSERT INTO machines VALUES('${A3}','A3'),('${A4}','A4');
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text UNIQUE, series_number text,
      machine_id uuid, label_count int DEFAULT 10, shift_id uuid, status text DEFAULT 'active', started_at timestamptz DEFAULT now());
    CREATE TABLE production_job_components(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid, component_label text,
      is_dren boolean, batch_number text, sort_order int);
    CREATE FUNCTION production_job_set_numbers() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER trg_production_job_set_numbers BEFORE INSERT ON production_jobs FOR EACH ROW EXECUTE FUNCTION production_job_set_numbers();`)
  for (const m of ['085_production_job_assembly_series.sql', '086_production_job_containers.sql', '088_machine_label_settings.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${m}`, import.meta.url), 'utf8'))
  }
  return db
}

let n = 0
const job = async (db, machine, labels = 10) => (await db.query(
  `INSERT INTO production_jobs(order_number, machine_id, label_count) VALUES($1,$2,$3) RETURNING id`, [`Z/${++n}/12/26`, machine, labels])).rows[0]
const configure = (db, machine, enabled, prefix, day) =>
  db.query('SELECT * FROM machine_label_settings_set($1,$2,$3,$4)', [machine, enabled, prefix, day]).then(r => r.rows[0])
const status = (db, machine) => db.query('SELECT * FROM production_label_status($1)', [machine]).then(r => r.rows[0])
// Pomija 30-sekundową blokadę między pojemnikami (symuluje upływ czasu).
const age = db => db.exec(`UPDATE production_job_containers SET created_at = created_at - interval '1 hour'`)
const start = async (db, jobId, day) => {
  const row = (await db.query('SELECT * FROM production_job_start_container($1,$2)', [jobId, day])).rows[0]
  await age(db)
  return row
}

test('a machine is off until configured; series without letter, from the initial day, shown to the operator', async () => {
  const db = await setup()
  try {
    const j = await job(db, A3)
    await assert.rejects(start(db, j.id, 1), /nie są włączone na tym automacie/)
    await assert.rejects(configure(db, A3, true, '', null), /początkowy dzień/)
    await configure(db, A3, true, '', 302)
    assert.deepEqual(await status(db, A3), { enabled: true, series_prefix: null, current_day: 302, day_containers: 0, next_series: '30201', last_series: null })
    assert.equal((await start(db, j.id, 302)).series_number, '30201')
    assert.equal((await start(db, j.id, 302)).series_number, '30202')
    assert.equal((await status(db, A3)).next_series, '30203')
    // Druga maszyna dalej wyłączona.
    await assert.rejects(start(db, (await job(db, A4)).id, 302), /nie są włączone/)
    // Litera opcjonalna - po ustawieniu dochodzi do serii.
    await configure(db, A3, true, 'a', 302)
    assert.equal((await start(db, j.id, 302)).series_number, 'A-30203')
    await assert.rejects(configure(db, A3, true, 'AB', 302), /jedna litera/)
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM audit_logs WHERE table_name='machine_label_settings'`)).rows[0].n, 2)
  } finally { await db.close() }
})

test('duplicates are blocked: double click, stale day on screen, same series on two machines, day going back', async () => {
  const db = await setup()
  try {
    await configure(db, A3, true, null, 5)
    await configure(db, A4, true, null, 5)
    const j3 = await job(db, A3), j4 = await job(db, A4)
    await db.query('SELECT * FROM production_job_start_container($1,$2)', [j3.id, 5])
    await assert.rejects(db.query('SELECT * FROM production_job_start_container($1,$2)', [j3.id, 5]), /00501 nadano przed chwilą.*Drukuj ponownie/)
    await age(db)
    await assert.rejects(start(db, j4.id, 5), /Seria 00501 już istnieje.*literę automatu/)
    await configure(db, A4, true, 'B', 5)
    assert.equal((await start(db, j4.id, 5)).series_number, 'B-00501')
    await assert.rejects(start(db, j3.id, 4), /Bieżący dzień produkcyjny automatu to 5/)
    await assert.rejects(configure(db, A3, true, null, 4), /mniejszy niż ostatnio użyty/)
    const count = (await db.query('SELECT count(*)::int AS n FROM production_job_containers')).rows[0].n
    assert.equal(count, 2)
  } finally { await db.close() }
})

test('operator moves to the next day only by +1, only once, only after a container on the current day', async () => {
  const db = await setup()
  try {
    await configure(db, A3, true, null, 7)
    const next = expected => db.query('SELECT * FROM production_label_next_day($1,$2)', [A3, expected]).then(r => r.rows[0])
    await db.exec(`UPDATE profiles SET role='operator'`)
    await assert.rejects(configure(db, A3, true, null, 9), /Brak dostępu/)
    await assert.rejects(next(7), /nie nadano jeszcze żadnego pojemnika/)
    const j = await job(db, A3)
    await start(db, j.id, 7)
    assert.equal((await next(7)).current_day, 8)
    await assert.rejects(next(7), /już zmieniony \(teraz 8\)/)
    assert.equal((await start(db, j.id, 8)).series_number, '00801')
  } finally { await db.close() }
})

test('reprint is counted and label limit still applies', async () => {
  const db = await setup()
  try {
    await configure(db, A3, true, null, 1)
    const j = await job(db, A3, 1)
    const c = await start(db, j.id, 1)
    await assert.rejects(start(db, j.id, 1), /wszystkie etykiety zlecenia \(1\)/)
    await db.query('SELECT * FROM production_job_container_reprinted($1)', [c.id])
    const again = (await db.query('SELECT * FROM production_job_container_reprinted($1)', [c.id])).rows[0]
    assert.equal(again.reprint_count, 2)
    assert.ok(again.last_reprinted_at)
  } finally { await db.close() }
})

test('migration 088 is idempotent', async () => {
  const db = await setup()
  try {
    await configure(db, A3, true, 'A', 3)
    await db.exec(await readFile(new URL('../supabase/migrations/088_machine_label_settings.sql', import.meta.url), 'utf8'))
    assert.equal((await status(db, A3)).current_day, 3)
  } finally { await db.close() }
})
