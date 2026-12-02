import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import fs from 'node:fs'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'

const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4', A9 = '00000000-0000-0000-0000-0000000000a9'

async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated;
    CREATE SEQUENCE production_job_seq START 1;
    CREATE TABLE machines(id uuid PRIMARY KEY, code text);
    INSERT INTO machines VALUES('${A3}','A3'),('${A4}','A4'),('${A9}','A9');
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text UNIQUE, series_number text,
      machine_id uuid, status text DEFAULT 'active', started_at timestamptz DEFAULT now());
    CREATE FUNCTION production_job_set_numbers() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER trg_production_job_set_numbers BEFORE INSERT ON production_jobs FOR EACH ROW EXECUTE FUNCTION production_job_set_numbers();`)
  await db.exec(await readFile(new URL('../supabase/migrations/085_production_job_assembly_series.sql', import.meta.url), 'utf8'))
  return db
}

let n = 0
const start = (db, machine, day) => db.query(
  `INSERT INTO production_jobs(order_number, machine_id, production_day) VALUES($1,$2,$3) RETURNING series_number, production_container`,
  [`Z/${++n}/12/26`, machine, day]).then(r => r.rows[0])

test('series follows Z-XXXYY: machine letter, production day, container within the day', async () => {
  const db = await setup()
  try {
    assert.equal((await start(db, A3, 3)).series_number, 'A-00301')
    assert.equal((await start(db, A3, 3)).series_number, 'A-00302')
    assert.equal((await start(db, A4, 3)).series_number, 'B-00301')
    assert.equal((await start(db, A3, 4)).series_number, 'A-00401')
    assert.equal((await start(db, A3, 1000)).series_number, 'A-100001')
    assert.equal((await start(db, A4, 999)).series_number, 'B-99901')
  } finally { await db.close() }
})

test('production day cannot go backwards and unmapped machines are rejected', async () => {
  const db = await setup()
  try {
    await start(db, A3, 302)
    await assert.rejects(start(db, A3, 301), /mniejszy niż ostatnio użyty.*302/)
    assert.equal((await start(db, A4, 1)).series_number, 'B-00101')
    await assert.rejects(start(db, A9, 1), /oznaczenia literowego/)
  } finally { await db.close() }
})

test('jobs without a production day keep the old SER- numbering', async () => {
  const db = await setup()
  try {
    const row = (await db.query(`INSERT INTO production_jobs(order_number, machine_id) VALUES('Z/90/12/26','${A3}') RETURNING series_number`)).rows[0]
    assert.match(row.series_number, /^SER-A3-\d{8}-01$/)
  } finally { await db.close() }
})

test('series cannot be changed after start, other fields can', async () => {
  const db = await setup()
  try {
    await start(db, A3, 5)
    await db.exec(`UPDATE production_jobs SET order_number='Z/99/12/26', status='confirmed'`)
    await assert.rejects(db.exec(`UPDATE production_jobs SET series_number='A-00599'`), /nie można zmienić/)
    await assert.rejects(db.exec(`UPDATE production_jobs SET production_day=6`), /nie można zmienić/)
    const last = (await db.query(`SELECT * FROM production_job_last_day('${A3}')`)).rows[0]
    assert.deepEqual([last.production_day, last.series_number], [5, 'A-00501'])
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
