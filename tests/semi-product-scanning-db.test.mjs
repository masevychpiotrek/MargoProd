import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const actor = '00000000-0000-0000-0000-000000000001'
const machine = '00000000-0000-0000-0000-0000000000a3'
const other = '00000000-0000-0000-0000-0000000000a4'
const job = '00000000-0000-0000-0000-000000000010'

async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    CREATE TABLE machines(id uuid PRIMARY KEY, code text);
    CREATE TABLE app_feature_flags(key text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false, updated_at timestamptz, updated_by uuid);
    INSERT INTO app_feature_flags(key, enabled) VALUES ('label_printing', true);
    CREATE TABLE production_jobs(id uuid PRIMARY KEY, machine_id uuid, status text);
    CREATE TABLE production_job_components(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid, component_key text,
      sort_order int, batch_number text, status text DEFAULT 'oczekuje', entered_at timestamptz, entered_by uuid);
    CREATE TABLE production_job_component_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), component_id uuid, job_id uuid,
      previous_batch_number text, new_batch_number text, changed_by uuid, changed_at timestamptz DEFAULT now());
    CREATE TABLE audit_logs(user_id uuid, action text, table_name text, record_id uuid, old_values jsonb, new_values jsonb);
    INSERT INTO profiles VALUES('${actor}','operator',true,null);
    INSERT INTO machines VALUES('${machine}','A3'),('${other}','A4');
    INSERT INTO production_jobs VALUES('${job}','${machine}','active');
    INSERT INTO production_job_components(job_id, component_key, sort_order)
      SELECT '${job}', 'k' || n, n FROM generate_series(1, 20) n;`)
  const migration = await readFile(new URL('../supabase/migrations/099_semi_product_scanning.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  await db.exec(migration) // idempotentna
  return db
}

const scan = (db, slot, code, batch, error = null, m = machine) =>
  db.query('SELECT * FROM production_job_scan_apply($1,$2,$3,$4,$5,$6)', [m, slot, code, batch, 'scanner', error]).then(r => r.rows[0])
const batchOf = async (db, slot) =>
  (await db.query('SELECT batch_number FROM production_job_components WHERE sort_order=$1', [slot])).rows[0].batch_number

test('scanning is off until the admin flag and the machine setting are both on', async () => {
  const db = await setup()
  try {
    assert.equal((await db.query(`SELECT enabled FROM app_feature_flags WHERE key='semi_product_scanning'`)).rows[0].enabled, false)
    await assert.rejects(scan(db, 1, 'PY-A3-01', 'L-1001'), /nie jest włączone/)
    await db.exec(`UPDATE app_feature_flags SET enabled=true WHERE key='semi_product_scanning'`)
    await assert.rejects(scan(db, 1, 'PY-A3-01', 'L-1001'), /nie jest włączone/)

    const set = enabled => db.query('SELECT * FROM machine_scan_settings_set($1,$2)', [machine, enabled])
    await assert.rejects(set(true), /Brak dostępu/, 'operator nie włącza automatu')
    await db.exec(`UPDATE profiles SET role='manager'`)
    await set(true)
    const audit = (await db.query(`SELECT * FROM audit_logs WHERE table_name='machine_scan_settings'`)).rows
    assert.deepEqual([audit[0].old_values.enabled, audit[0].new_values.enabled], [false, true])
    assert.equal((await scan(db, 1, 'PY-A3-01', 'L-1001')).result, 'saved')
    await db.exec(await readFile(new URL('../supabase/migrations/099_semi_product_scanning.sql', import.meta.url), 'utf8'))
    assert.equal((await db.query(`SELECT enabled FROM machine_scan_settings`)).rows[0].enabled, true, 'ponowna migracja nie wyłącza')
  } finally { await db.close() }
})

test('scan saves, exchanges with history, ignores the same batch and logs every error without changing data', async () => {
  const db = await setup()
  try {
    await db.exec(`UPDATE app_feature_flags SET enabled=true WHERE key='semi_product_scanning';
      INSERT INTO machine_scan_settings(machine_id, enabled) VALUES ('${machine}', true);`)

    const saved = await scan(db, 3, 'py-a3-03', ' 2412-055 ')
    assert.equal(saved.result, 'saved')
    assert.equal(saved.slot_code, 'PY-A3-03')
    assert.equal(await batchOf(db, 3), '2412-055')
    assert.equal((await db.query('SELECT count(*)::int n FROM production_job_component_history')).rows[0].n, 0, 'pierwszy wpis bez historii, jak ręcznie')

    assert.equal((await scan(db, 3, 'PY-A3-03', '2412-055')).result, 'unchanged')

    const exchanged = await scan(db, 3, 'PY-A3-03', '2412-077')
    assert.equal(exchanged.result, 'exchanged')
    assert.equal(exchanged.previous_batch_number, '2412-055')
    assert.equal(await batchOf(db, 3), '2412-077')
    const hist = (await db.query('SELECT * FROM production_job_component_history')).rows
    assert.deepEqual([hist.length, hist[0].previous_batch_number, hist[0].new_batch_number], [1, '2412-055', '2412-077'])
    const audit = (await db.query(`SELECT * FROM audit_logs WHERE action='production_job_component_update' ORDER BY new_values->>'batch_number'`)).rows
    assert.equal(audit.length, 2)
    assert.equal(audit[1].new_values.source, 'scan_scanner')

    const errors = [
      [null, null, '2412-099', /bez etykiety miejsca/],
      [4, 'PY-A4-04', '2412-099', /innego|nie należy/],
      [4, 'PY-A3-04', 'PY-A3-05', /nie jest numerem|To nie jest/],
      [4, 'PY-A3-04', 'ab', /To nie jest/],
      [21, 'PY-A3-21', '2412-099', /nie ma miejsca/],
      [4, 'PY-A3-04', '2412-099', /Kod nieznany/, 'Kod nieznany']
    ]
    for (const [slot, code, batch, re, clientError] of errors) {
      const row = await scan(db, slot, code, batch, clientError ?? null)
      assert.equal(row.result, 'error')
      assert.match(row.message, re)
    }
    assert.equal(await batchOf(db, 4), null, 'błędny skan niczego nie zapisuje')

    await db.exec(`UPDATE production_jobs SET status='confirmed'`)
    const noJob = await scan(db, 5, 'PY-A3-05', '2412-100')
    assert.equal(noJob.result, 'error')
    assert.match(noJob.message, /Brak aktywnego zlecenia/)
    assert.equal(noJob.job_id, null)

    await assert.rejects(scan(db, 1, 'PY-A4-01', 'x', null, other), /nie jest włączone/, 'inny automat nie ma włączonego skanowania')
  } finally { await db.close() }
})

test('acknowledge marks only the given pending scans and needs an active account', async () => {
  const db = await setup()
  try {
    await db.exec(`UPDATE app_feature_flags SET enabled=true WHERE key='semi_product_scanning';
      INSERT INTO machine_scan_settings(machine_id, enabled) VALUES ('${machine}', true);`)
    const a = await scan(db, 1, 'PY-A3-01', 'L-1')
    const b = await scan(db, 2, 'PY-A3-02', 'L-2')
    const ack = ids => db.query('SELECT production_job_scans_acknowledge($1::uuid[]) n', [ids]).then(r => r.rows[0].n)
    assert.equal(await ack([a.id]), 1)
    assert.equal(await ack([a.id]), 0, 'drugie potwierdzenie nic nie zmienia')
    const pending = (await db.query('SELECT id FROM production_job_scans WHERE acknowledged_at IS NULL')).rows.map(r => r.id)
    assert.deepEqual(pending, [b.id])
    await db.exec(`UPDATE profiles SET is_active=false`)
    await assert.rejects(ack([b.id]), /Brak dostępu/)
    await assert.rejects(scan(db, 3, 'PY-A3-03', 'L-3'), /Brak dostępu/)
  } finally { await db.close() }
})
