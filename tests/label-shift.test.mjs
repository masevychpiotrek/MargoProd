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
    CREATE TABLE shifts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), machine_id uuid, shift_type text, started_at timestamptz, ended_at timestamptz);
    CREATE SEQUENCE production_job_seq START 1;
    CREATE TABLE machines(id uuid PRIMARY KEY, code text);
    INSERT INTO machines VALUES('${A3}','A3'),('${A4}','A4');
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text UNIQUE, series_number text,
      machine_id uuid, label_count int DEFAULT 10, shift_id uuid, status text DEFAULT 'active', started_at timestamptz DEFAULT now());
    CREATE TABLE production_job_components(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid, component_label text,
      is_dren boolean, batch_number text, sort_order int);
    CREATE FUNCTION production_job_set_numbers() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER trg_production_job_set_numbers BEFORE INSERT ON production_jobs FOR EACH ROW EXECUTE FUNCTION production_job_set_numbers();`)
  for (const m of ['085_production_job_assembly_series.sql', '086_production_job_containers.sql', '088_machine_label_settings.sql', '091_production_label_auto_day.sql', '092_production_label_shift.sql', '093_production_label_reprint_history.sql']) {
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

const shift = (db, type, from, to = null) => db.query(
  `INSERT INTO shifts(machine_id, shift_type, started_at, ended_at) VALUES($1,$2,($3::timestamp AT TIME ZONE 'Europe/Warsaw'),($4::timestamp AT TIME ZONE 'Europe/Warsaw')) RETURNING id`,
  [A3, type, from, to]).then(r => r.rows[0].id)
const containerShift = (db, series) => db.query(`SELECT s.shift_type FROM production_job_containers c JOIN shifts s ON s.id = c.shift_id WHERE c.series_number = $1`, [series]).then(r => r.rows[0]?.shift_type)
const reprint = (db, series) => db.query(`SELECT reprint_count FROM production_job_container_reprinted((SELECT id FROM production_job_containers WHERE series_number = $1))`, [series]).then(r => r.rows[0].reprint_count)

test('a container belongs to the shift it was made on, even when the order started on an earlier shift', async () => {
  const db = await setup()
  try {
    const first = await shift(db, 'I', '2026-12-03 06:00', '2026-12-03 14:00')
    await at(db, '2026-12-03 08:00')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    await db.query(`UPDATE production_jobs SET shift_id = $1`, [first])   // zlecenie rozpoczęte na zmianie I
    assert.equal(await start(db, j.id, 410), '41001')
    assert.equal(await containerShift(db, '41001'), 'I')
    await shift(db, 'II', '2026-12-03 14:00')
    await at(db, '2026-12-03 15:00')
    assert.equal(await start(db, j.id, 410), '41002')
    assert.equal(await containerShift(db, '41002'), 'II')
  } finally { await db.close() }
})

test('operator reprints only labels of the current shift; manager reprints any', async () => {
  const db = await setup()
  try {
    await shift(db, 'I', '2026-12-03 06:00', '2026-12-03 14:00')
    await at(db, '2026-12-03 08:00')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    await start(db, j.id, 410)
    await shift(db, 'II', '2026-12-03 14:00')
    await at(db, '2026-12-03 15:00')
    await start(db, j.id, 410)
    await db.exec(`UPDATE profiles SET role='operator'`)
    assert.equal(await reprint(db, '41002'), 1)
    await assert.rejects(reprint(db, '41001'), /41001 nadano na innej zmianie — ponownie wydrukować ją może tylko kierownik/)
    await db.exec(`UPDATE profiles SET role='manager'`)
    assert.equal(await reprint(db, '41001'), 1)
  } finally { await db.close() }
})

test('migration 092 moves existing containers to the shift they were made on and is idempotent', async () => {
  const db = await setup()
  try {
    const first = await shift(db, 'I', '2026-12-03 06:00', '2026-12-03 14:00')
    const second = await shift(db, 'II', '2026-12-03 14:00')
    await at(db, '2026-12-03 15:00')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    await start(db, j.id, 410)
    await db.query(`UPDATE production_job_containers SET shift_id = $1`, [first])   // stary błąd: zmiana zlecenia
    await db.exec(await readFile(new URL('../supabase/migrations/092_production_label_shift.sql', import.meta.url), 'utf8'))
    assert.equal((await db.query(`SELECT shift_id FROM production_job_containers`)).rows[0].shift_id, second)
  } finally { await db.close() }
})

test('every reprint is logged with who printed it (migration 093)', async () => {
  const db = await setup()
  try {
    await shift(db, 'I', '2026-12-03 06:00')
    await at(db, '2026-12-03 08:00')
    await configure(db, A3, 410)
    const j = await job(db, A3)
    await start(db, j.id, 410)
    assert.equal(await reprint(db, '41001'), 1)
    assert.equal(await reprint(db, '41001'), 2)
    const logs = (await db.query(`SELECT user_id, new_values FROM audit_logs WHERE new_values->>'event' = 'label_reprint' ORDER BY new_values->>'reprint_count'`)).rows
    assert.equal(logs.length, 2)
    assert.equal(logs[0].user_id, actor)
    assert.deepEqual([logs[0].new_values.series_number, logs[0].new_values.job_id, logs[1].new_values.reprint_count], ['41001', j.id, 2])
    await db.exec(`UPDATE profiles SET role='operator'`)
    await db.exec(`UPDATE shifts SET started_at = now() + interval '1 day'`)   // etykieta z innej zmiany
    await assert.rejects(reprint(db, '41001'), /tylko kierownik/)
    assert.equal((await db.query(`SELECT count(*)::int n FROM audit_logs WHERE new_values->>'event' = 'label_reprint'`)).rows[0].n, 2)
  } finally { await db.close() }
})
