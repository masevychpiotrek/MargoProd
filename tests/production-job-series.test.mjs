import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import fs from 'node:fs'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'

const actor = '00000000-0000-0000-0000-000000000001'
const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4', A9 = '00000000-0000-0000-0000-0000000000a9'

// Baza po migracjach 085 (seria na zleceniu) i 086 (seria na pojemniku, wycofanie 085).
async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${actor}','operator',true,null);
    CREATE TABLE shifts(id uuid PRIMARY KEY);
    CREATE SEQUENCE production_job_seq START 1;
    CREATE TABLE machines(id uuid PRIMARY KEY, code text);
    INSERT INTO machines VALUES('${A3}','A3'),('${A4}','A4'),('${A9}','A9');
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text UNIQUE, series_number text,
      machine_id uuid, label_count int DEFAULT 10, shift_id uuid, status text DEFAULT 'active', started_at timestamptz DEFAULT now());
    CREATE TABLE production_job_components(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid, component_label text,
      is_dren boolean, batch_number text, sort_order int);
    CREATE FUNCTION production_job_set_numbers() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER trg_production_job_set_numbers BEFORE INSERT ON production_jobs FOR EACH ROW EXECUTE FUNCTION production_job_set_numbers();`)
  for (const m of ['085_production_job_assembly_series.sql', '086_production_job_containers.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${m}`, import.meta.url), 'utf8'))
  }
  return db
}

let n = 0
async function job(db, machine, labels = 10) {
  const row = (await db.query(`INSERT INTO production_jobs(order_number, machine_id, label_count) VALUES($1,$2,$3) RETURNING id, series_number`,
    [`Z/${++n}/12/26`, machine, labels])).rows[0]
  return row
}
const container = (db, jobId, day) => db.query('SELECT * FROM production_job_start_container($1,$2)', [jobId, day]).then(r => r.rows[0])

test('every container (label) gets its own Z-XXXYY series, YY counted per machine and day across jobs', async () => {
  const db = await setup()
  try {
    const j1 = await job(db, A3), j2 = await job(db, A3), jb = await job(db, A4)
    let c = await container(db, j1.id, 3)
    assert.deepEqual([c.series_number, c.label_no, c.container_no], ['A-00301', 1, 1])
    assert.equal((await container(db, j1.id, 3)).series_number, 'A-00302')
    c = await container(db, j1.id, 4)
    assert.deepEqual([c.series_number, c.label_no], ['A-00401', 3])
    await assert.rejects(container(db, j2.id, 3), /mniejszy niż ostatnio użyty.*4/)
    c = await container(db, j2.id, 4)
    assert.deepEqual([c.series_number, c.label_no], ['A-00402', 1])
    assert.equal((await container(db, jb.id, 3)).series_number, 'B-00301')
    assert.equal((await container(db, jb.id, 1000)).series_number, 'B-100001')
  } finally { await db.close() }
})

test('job-level series from 085 is rolled back: jobs keep SER- numbers and accept no production_day', async () => {
  const db = await setup()
  try {
    assert.match((await job(db, A3)).series_number, /^SER-A3-\d{8}-01$/)
    await assert.rejects(db.exec(`INSERT INTO production_jobs(order_number, machine_id, production_day) VALUES('Z/x/12/26','${A3}',1)`), /production_day/)
  } finally { await db.close() }
})

test('label limit, inactive jobs, unmapped machines and access are enforced', async () => {
  const db = await setup()
  try {
    const small = await job(db, A3, 2)
    await container(db, small.id, 1)
    await container(db, small.id, 1)
    await assert.rejects(container(db, small.id, 1), /wszystkie etykiety zlecenia \(2\)/)
    const other = await job(db, A9)
    await assert.rejects(container(db, other.id, 1), /oznaczenia literowego/)
    const done = await job(db, A4)
    await db.exec(`UPDATE production_jobs SET status='confirmed' WHERE id='${done.id}'`)
    await assert.rejects(container(db, done.id, 1), /nie jest aktywne/)
    const open = await job(db, A4)
    await assert.rejects(container(db, open.id, 0), /numer dnia/)
    await db.exec(`UPDATE profiles SET is_active=false`)
    await assert.rejects(container(db, open.id, 1), /Brak dostępu/)
  } finally { await db.close() }
})

test('container stores the batches snapshot at start and last-day hint follows the newest container', async () => {
  const db = await setup()
  try {
    const j = await job(db, A3)
    await db.exec(`INSERT INTO production_job_components(job_id, component_label, is_dren, batch_number, sort_order) VALUES
      ('${j.id}','Igła biorcza',false,'IG-1',3),('${j.id}','Stacja 1 — lewa',true,null,13)`)
    const c = await container(db, j.id, 7)
    await db.exec(`UPDATE production_job_components SET batch_number='IG-2' WHERE component_label='Igła biorcza'`)
    assert.deepEqual(c.batches.map(b => [b.component_label, b.batch_number]), [['Igła biorcza', 'IG-1'], ['Stacja 1 — lewa', null]])
    await container(db, j.id, 8)
    const last = (await db.query(`SELECT * FROM production_container_last('${A3}')`)).rows[0]
    assert.deepEqual([last.production_day, last.series_number], [8, 'A-00801'])
    const second = (await db.query(`SELECT batches FROM production_job_containers WHERE label_no=2`)).rows[0]
    assert.equal(second.batches[0].batch_number, 'IG-2')
  } finally { await db.close() }
})

const domain = ts.transpileModule(fs.readFileSync(new URL('../src/lib/productionJobs.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 }
}).outputText
const lib = await import(`data:text/javascript;base64,${Buffer.from(domain).toString('base64')}`)

test('client helpers match the database format', () => {
  assert.equal(lib.assemblySeriesLetter('A3'), 'A')
  assert.equal(lib.assemblySeriesLetter('a4'), 'B')
  assert.equal(lib.assemblySeriesLetter('A9'), null)
  assert.equal(lib.formatAssemblySeries('A', 3, 2), 'A-00302')
  assert.equal(lib.formatAssemblySeries('B', 1000, 1), 'B-100001')
  assert.equal(lib.productionDayError('003', 2), null)
  assert.match(lib.productionDayError('001', 2), /mniejszy/)
  assert.match(lib.productionDayError('', null), /Wpisz/)
  assert.match(lib.productionDayError('0', null), /Wpisz/)
})
