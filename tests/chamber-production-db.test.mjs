import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const jan = '00000000-0000-0000-0000-000000000001', ewa = '00000000-0000-0000-0000-000000000002', boss = '00000000-0000-0000-0000-000000000003'
const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4'
const KEYS = ['komora', 'igla', 'zatyczka', 'filtr_plynu', 'filtr_powietrza', 'oslonka_igly', 'mieszanina']

async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE TABLE test_user(id uuid); INSERT INTO test_user VALUES('${boss}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.test_user $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${jan}','operator',true,null),('${ewa}','operator',true,null),('${boss}','manager',true,null);
    CREATE TYPE audit_action AS ENUM ('config_change');
    CREATE TABLE audit_logs(user_id uuid, action audit_action, table_name text, record_id uuid, old_values jsonb, new_values jsonb);
    CREATE TABLE machines(id uuid PRIMARY KEY, code text); INSERT INTO machines VALUES('${A3}','A3'),('${A4}','A4');
    CREATE TABLE shifts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), machine_id uuid, started_at timestamptz, ended_at timestamptz);
    CREATE SEQUENCE production_job_seq START 1;
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text UNIQUE, series_number text,
      machine_id uuid, label_count int DEFAULT 10, shift_id uuid, status text DEFAULT 'active', started_at timestamptz DEFAULT now());
    CREATE TABLE production_job_components(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid, component_label text,
      is_dren boolean, batch_number text, sort_order int);
    CREATE FUNCTION production_job_set_numbers() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER trg_production_job_set_numbers BEFORE INSERT ON production_jobs FOR EACH ROW EXECUTE FUNCTION production_job_set_numbers();`)
  for (const m of ['085_production_job_assembly_series', '086_production_job_containers', '088_machine_label_settings', '091_production_label_auto_day', '101_chamber_stock_production']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'))
  }
  await db.exec(`CREATE TABLE test_clock(at timestamptz); INSERT INTO test_clock VALUES (now());
    CREATE OR REPLACE FUNCTION production_label_now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT at FROM test_clock $$;`)
  const q = (sql, args = []) => db.query(sql, args).then(r => r.rows)
  const api = {
    db, q,
    as: id => q('UPDATE test_user SET id = $1', [id]),
    at: local => q(`UPDATE test_clock SET at = ($1::timestamp AT TIME ZONE 'Europe/Warsaw')`, [local]),
    configure: (m = A3, day = 41, prefix = null, pieces = 500, on = true) => q('SELECT * FROM chamber_settings_set($1,$2,$3,$4,$5)', [m, on, prefix, day, pieces]),
    run: (m = A3, shift = 'I') => q('SELECT * FROM chamber_run_start($1,$2)', [m, shift]).then(r => r[0]),
    set: (key, batch, correction = false, m = A3) => q('SELECT chamber_component_set($1,$2,$3,$4) AS n', [m, key, batch, correction]).then(r => r[0].n),
    start: (sides = ['LEWA', 'PRAWA'], m = A3) => q('SELECT * FROM chamber_containers_start($1,$2)', [m, sides]),
    close: (id, n = 500) => q('SELECT * FROM chamber_container_close($1,$2)', [id, n]),
    batches: (id, key) => q('SELECT batch_number, from_start FROM chamber_container_batches WHERE container_id=$1 AND component_key=$2 ORDER BY added_at, from_start DESC', [id, key])
  }
  await api.at('2026-12-03 07:00')
  return api
}
async function ready() {
  const t = await setup()
  await t.configure(); await t.as(jan); await t.run()
  for (const k of KEYS) await t.set(k, `${k}-1`)
  return t
}

test('a pair gets two consecutive series, LEWA first, each with all 7 components', async () => {
  const t = await ready()
  try {
    assert.deepEqual((await t.q('SELECT * FROM chamber_status($1)', [A3]))[0], { production_day: 41, pieces_per_container: 500, next_series: ['04101', '04102'] })
    const pair = await t.start(['PRAWA', 'LEWA'])
    assert.deepEqual(pair.map(c => [c.side, c.series_number, c.shift_type]), [['LEWA', '04101', 'I'], ['PRAWA', '04102', 'I']])
    for (const c of pair) assert.equal((await t.q('SELECT 1 FROM chamber_container_batches WHERE container_id=$1', [c.id])).length, 7)
    await assert.rejects(t.start(), /już otwarty pojemnik/)
  } finally { await t.db.close() }
})

test('an exchange is added only to containers open at that moment', async () => {
  const t = await ready()
  try {
    const [l1, p1] = await t.start()
    await t.at('2026-12-03 08:00'); await t.close(l1.id)
    const [l2] = await t.start(['LEWA'])
    assert.equal(l2.series_number, '04103')
    await t.at('2026-12-03 09:00')
    assert.equal(await t.set('igla', 'igla-2'), 2)
    assert.deepEqual((await t.batches(l1.id, 'igla')).map(b => b.batch_number), ['igla-1'])
    for (const c of [p1, l2]) assert.deepEqual(await t.batches(c.id, 'igla'), [{ batch_number: 'igla-1', from_start: true }, { batch_number: 'igla-2', from_start: false }])
    await t.close(p1.id)
    const [p2] = await t.start(['PRAWA'])
    assert.deepEqual((await t.batches(p2.id, 'igla')).map(b => b.batch_number), ['igla-2'])
  } finally { await t.db.close() }
})

test('a correction replaces the mistyped batch instead of adding a second one', async () => {
  const t = await ready()
  try {
    const [l] = await t.start()
    await t.set('komora', 'komora-OK', true)
    assert.deepEqual(await t.batches(l.id, 'komora'), [{ batch_number: 'komora-OK', from_start: true }])
  } finally { await t.db.close() }
})

test('the day moves +1 after 06:00, open containers and batches pass to the next operator', async () => {
  const t = await ready()
  try {
    await t.at('2026-12-04 05:30')
    const [l, p] = await t.start()
    assert.deepEqual([l.series_number, l.shift_type], ['04101', 'III'])
    await t.at('2026-12-04 06:10'); await t.as(ewa); await t.run()
    assert.equal((await t.q('SELECT 1 FROM chamber_runs WHERE ended_at IS NULL')).length, 1)
    await t.set('mieszanina', 'mix-2')
    assert.equal((await t.batches(l.id, 'mieszanina')).length, 2)
    await t.close(l.id, 480); await t.close(p.id, 500)
    assert.deepEqual((await t.start()).map(c => c.series_number), ['04201', '04202'])
  } finally { await t.db.close() }
})

test('blocks: disabled machine, missing components, running IS PRO shift, no run, roles, quantity', async () => {
  const t = await setup()
  try {
    await t.as(jan)
    await assert.rejects(t.run(), /nie jest włączona/)
    await assert.rejects(t.configure(), /Brak dostępu/)
    await t.as(boss); await t.configure(); await t.as(jan)
    await t.q(`INSERT INTO shifts(machine_id, started_at) VALUES($1, production_label_now() - interval '1 hour')`, [A3])
    await assert.rejects(t.run(), /trwa zmiana IS PRO/)
    await t.q('UPDATE shifts SET ended_at = now()')
    await assert.rejects(t.set('igla', 'abc'), /zakończona/)
    const run = await t.run()
    await assert.rejects(t.start(), /wszystkich składników/)
    for (const k of KEYS) await t.set(k, `${k}-1`)
    await assert.rejects(t.set('dren', 'abc'), /Nieznany składnik/)
    const [l] = await t.start(['LEWA'])
    await assert.rejects(t.close(l.id, 0), /liczbę sztuk/)
    await t.close(l.id); await assert.rejects(t.close(l.id), /już zamknięty/)
    await t.as(ewa); await assert.rejects(t.q('SELECT chamber_run_end($1)', [run.id]), /innego operatora/)
    await t.as(jan); await t.q('SELECT chamber_run_end($1)', [run.id])
    await assert.rejects(t.start(['LEWA']), /zakończona/)
  } finally { await t.db.close() }
})

test('the same series on two machines needs a letter; the day never goes back; the IS PRO counter is untouched', async () => {
  const t = await ready()
  try {
    await t.start()
    await t.as(boss)
    await assert.rejects(t.configure(A3, 40), /mniejszy/)
    await t.configure(A4); await t.as(ewa); await t.run(A4)
    for (const k of KEYS) await t.set(k, `${k}-9`, false, A4)
    await assert.rejects(t.start(['LEWA'], A4), /literę automatu/)
    await t.as(boss); await t.configure(A4, 41, 'b'); await t.as(ewa)
    assert.equal((await t.start(['LEWA'], A4))[0].series_number, 'B-04101')
    assert.equal((await t.q('SELECT 1 FROM production_job_containers')).length, 0)
    assert.equal((await t.q('SELECT 1 FROM machine_label_settings')).length, 0)
  } finally { await t.db.close() }
})
