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
  for (const m of ['085_production_job_assembly_series.sql', '086_production_job_containers.sql', '088_machine_label_settings.sql', '091_production_label_auto_day.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${m}`, import.meta.url), 'utf8'))
  }
  // Zegar testu (czas polski) zamiast now().
  await db.exec(`CREATE TABLE test_clock(at timestamptz); INSERT INTO test_clock VALUES (now());
    CREATE OR REPLACE FUNCTION production_label_now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT at FROM test_clock $$;`)
  return db
}

let n = 0
const job = async (db, machine, labels = 50) => (await db.query(
  `INSERT INTO production_jobs(order_number, machine_id, label_count) VALUES($1,$2,$3) RETURNING id`, [`Z/${++n}/12/26`, machine, labels])).rows[0]
const configure = (db, machine, day, prefix = null) =>
  db.query('SELECT * FROM machine_label_settings_set($1,true,$2,$3)', [machine, prefix, day]).then(r => r.rows[0])
const status = (db, machine) => db.query('SELECT * FROM production_label_status($1)', [machine]).then(r => r.rows[0])
const at = (db, local) => db.query(`UPDATE test_clock SET at = ($1::timestamp AT TIME ZONE 'Europe/Warsaw')`, [local])
const start = (db, jobId, day) => db.query('SELECT * FROM production_job_start_container($1,$2)', [jobId, day]).then(r => r.rows[0].series_number)

test('the production day runs 06:00-06:00 through shifts I, II, III and moves +1 with the first container after 06:00', async () => {
  const db = await setup()
  try {
    await at(db, '2026-12-03 06:30')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    assert.equal(await start(db, j.id, 410), '41001')          // zmiana I
    await at(db, '2026-12-03 15:00'); assert.equal(await start(db, j.id, 410), '41002')   // zmiana II
    await at(db, '2026-12-03 23:30'); assert.equal(await start(db, j.id, 410), '41003')   // zmiana III
    await at(db, '2026-12-04 05:59'); assert.equal(await start(db, j.id, 410), '41004')   // dalej zmiana III
    assert.equal((await status(db, A3)).next_series, '41005')
    // 06:00 - nowy dzień produkcyjny; operator widzi go od razu, bez klikania
    await at(db, '2026-12-04 06:00')
    assert.deepEqual(await status(db, A3), { enabled: true, series_prefix: null, current_day: 411, day_containers: 0, next_series: '41101', last_series: '41004' })
    assert.equal(await start(db, j.id, 411), '41101')
    await at(db, '2026-12-04 07:00'); assert.equal(await start(db, j.id, 411), '41102')
    const audit = (await db.query(`SELECT new_values FROM audit_logs WHERE new_values ? 'reason'`)).rows
    assert.equal(audit.length, 1)
    assert.equal(audit[0].new_values.current_day, 411)
  } finally { await db.close() }
})

test('no production on shift I: the day changes with the first container on shift II; days without production use no number', async () => {
  const db = await setup()
  try {
    await at(db, '2026-12-03 10:00')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    assert.equal(await start(db, j.id, 410), '41001')
    // 04.12 - przestój cały dzień, 05.12 produkcja dopiero od zmiany II
    await at(db, '2026-12-05 14:20')
    assert.equal((await status(db, A3)).next_series, '41101')
    assert.equal(await start(db, j.id, 410), '41101')   // ekran otwarty od wczoraj (stary dzień) - i tak nowy dzień
    await at(db, '2026-12-05 22:10'); assert.equal(await start(db, j.id, 411), '41102')
  } finally { await db.close() }
})

test('stale or wrong day is rejected; manager can still set the day; operator cannot change the day', async () => {
  const db = await setup()
  try {
    await at(db, '2026-12-03 08:00')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    assert.equal(await start(db, j.id, 410), '41001')
    await at(db, '2026-12-03 08:10')
    await assert.rejects(start(db, j.id, 409), /dzień produkcyjny automatu to 410/)
    // 30-sekundowa blokada działa na zegarze automatu
    assert.equal(await start(db, j.id, 410), '41002')
    await at(db, '2026-12-03 08:10:10')
    await assert.rejects(start(db, j.id, 410), /nadano przed chwilą/)
    // kierownik poprawia numer dnia ręcznie
    await configure(db, A3, 420)
    await at(db, '2026-12-03 09:00')
    assert.equal(await start(db, j.id, 420), '42001')
    await db.exec(`UPDATE profiles SET role='operator'`)
    await assert.rejects(db.query('SELECT production_label_next_day($1, 420)', [A3]), /Brak dostępu/)
    await assert.rejects(configure(db, A3, 421), /Brak dostępu/)
  } finally { await db.close() }
})

test('migration 091 is idempotent', async () => {
  const db = await setup()
  try {
    await db.exec(await readFile(new URL('../supabase/migrations/091_production_label_auto_day.sql', import.meta.url), 'utf8'))
  } finally { await db.close() }
})
