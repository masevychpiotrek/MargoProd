import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4', A9 = '00000000-0000-0000-0000-0000000000a9'

async function setup(role = 'manager') {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('00000000-0000-0000-0000-000000000001','${role}',true,null);
    CREATE TABLE machines(id uuid PRIMARY KEY, name text, code text);
    INSERT INTO machines VALUES('${A3}','Automat 3','A3'),('${A4}','Automat 4','A4'),('${A9}','Automat 9','A9');`)
  const sql = await readFile(new URL('../supabase/migrations/093_issue_presets.sql', import.meta.url), 'utf8')
  await db.exec(sql)
  return { db, sql }
}

const codes = (db, machine, type) => db.query(
  `SELECT code, station_hints FROM issue_presets WHERE ${machine ? 'machine_id = $1' : 'machine_id IS NULL'} AND report_type = $${machine ? 2 : 1} ORDER BY sort_order`,
  machine ? [machine, type] : [type]
).then(r => r.rows)

test('lista domyślna i własne listy A3/A4 z kolejnością wg danych', async () => {
  const { db } = await setup()
  const def = await codes(db, null, 'downtime')
  assert.equal(def.length, 15)
  assert.equal(def.at(-1).code, 'inne')
  assert.deepEqual(def.find(r => r.code === 'filtr_plynu').station_hints, [30, 32, 33, 34])

  const a4 = await codes(db, A4, 'downtime')
  assert.deepEqual(a4.slice(0, 4).map(r => r.code), ['filtr_plynu', 'dren', 'igla', 'komora_kroplowa'])
  assert.deepEqual(a4.find(r => r.code === 'dren').station_hints, [1, 3, 4, 2, 5, 6])

  const a3 = await codes(db, A3, 'downtime')
  assert.deepEqual(a3.slice(0, 3).map(r => r.code), ['dren', 'komora_kroplowa', 'wyladunek'])

  // Odrzut: stacje kontrolne + przyczyny przypięte do kontroli
  const a4rej = await codes(db, A4, 'reject')
  assert.deepEqual(a4rej.find(r => r.code === 'stacje_odrzutu').station_hints, [11, 20, 6, 15])
  assert.deepEqual(a4rej.find(r => r.code === 'tasma').station_hints, [20])
  assert.deepEqual((await codes(db, A3, 'reject')).find(r => r.code === 'stacje_odrzutu').station_hints, [11, 6, 20, 15])

  // Automat bez własnej listy korzysta z domyślnej
  assert.equal((await codes(db, A9, 'downtime')).length, 0)
})

test('migracja jest powtarzalna (bez duplikatów)', async () => {
  const { db, sql } = await setup()
  const before = (await db.query('SELECT count(*)::int n FROM issue_presets')).rows[0].n
  await db.exec(sql)
  const after = (await db.query('SELECT count(*)::int n FROM issue_presets')).rows[0].n
  assert.equal(after, before)
  await assert.rejects(db.query(`INSERT INTO issue_presets(machine_id, report_type, code, label) VALUES (NULL,'downtime','inne','X')`))
})

test('walidacja kolumn', async () => {
  const { db } = await setup()
  await assert.rejects(db.query(`INSERT INTO issue_presets(report_type, code, label) VALUES ('downtime','Zły Kod','X')`))
  await assert.rejects(db.query(`INSERT INTO issue_presets(report_type, code, label, station_mode) VALUES ('downtime','x','X','czasem')`))
  await assert.rejects(db.query(`INSERT INTO issue_presets(report_type, code, label) VALUES ('downtime','y','  ')`))
})
