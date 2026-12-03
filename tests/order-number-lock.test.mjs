import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import fs from 'node:fs'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'

const OP = '00000000-0000-0000-0000-000000000001', MGR = '00000000-0000-0000-0000-000000000002'

async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE SCHEMA auth; CREATE TABLE auth.current(uid uuid);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM auth.current $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${OP}','operator',true,null),('${MGR}','manager',true,null);
    CREATE TABLE production_jobs(id serial PRIMARY KEY, order_number text UNIQUE, status text DEFAULT 'active',
      started_at timestamptz DEFAULT now(), label_count int DEFAULT 10);`)
  await db.exec(await readFile(new URL('../supabase/migrations/089_production_job_order_number_lock.sql', import.meta.url), 'utf8'))
  return db
}
const as = (db, uid) => db.query('DELETE FROM auth.current').then(() => uid && db.query('INSERT INTO auth.current VALUES($1)', [uid]))
const rename = (db, from, to) => db.query('UPDATE production_jobs SET order_number=$2 WHERE order_number=$1', [from, to])

test('operator may fix a typo only within 30 minutes of start; later the database refuses', async () => {
  const db = await setup()
  try {
    await db.exec(`INSERT INTO production_jobs(order_number, started_at) VALUES
      ('Z/5/12/26', now() - interval '10 minutes'), ('Z/55/11/26', now() - interval '5 days')`)
    await as(db, OP)
    await rename(db, 'Z/5/12/26', 'Z/05/12/26')
    await assert.rejects(rename(db, 'Z/55/11/26', 'Z/03/12/26'), /tylko w ciągu 30 minut.*zatwierdź bieżące i rozpocznij nowe/)
    // Inne zmiany (zatwierdzenie) dalej działają; zatwierdzonego numeru operator nie zmieni nawet w 30 minut.
    await db.query(`UPDATE production_jobs SET status='confirmed' WHERE order_number IN ('Z/55/11/26','Z/05/12/26')`)
    await assert.rejects(rename(db, 'Z/05/12/26', 'Z/06/12/26'), /zatwierdzonego zlecenia/)
  } finally { await db.close() }
})

test('manager correction and SQL Editor (no user) are not limited', async () => {
  const db = await setup()
  try {
    await db.exec(`INSERT INTO production_jobs(order_number, status, started_at) VALUES ('Z/03/12/26','confirmed', now() - interval '7 days')`)
    await as(db, MGR)
    await rename(db, 'Z/03/12/26', 'Z/55/11/26')
    await as(db, null)
    await rename(db, 'Z/55/11/26', 'Z/56/11/26')
    assert.equal((await db.query('SELECT order_number FROM production_jobs')).rows[0].order_number, 'Z/56/11/26')
  } finally { await db.close() }
})

const domain = ts.transpileModule(fs.readFileSync(new URL('../src/lib/productionJobs.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 }
}).outputText
const lib = await import(`data:text/javascript;base64,${Buffer.from(domain).toString('base64')}`)

test('UI shows the fix button only during the first 30 minutes', () => {
  const now = new Date('2026-12-03T10:00:00Z')
  assert.equal(lib.orderNumberEditMinutesLeft('2026-12-03T09:55:00Z', now), 25)
  assert.equal(lib.orderNumberEditMinutesLeft('2026-12-03T09:30:00Z', now), 0)
  assert.equal(lib.orderNumberEditMinutesLeft('2026-11-26T12:03:00Z', now), 0)
  assert.equal(lib.orderNumberEditMinutesLeft('bzdura', now), 0)
})
