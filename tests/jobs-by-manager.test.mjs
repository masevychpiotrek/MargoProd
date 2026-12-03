import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const OP = '00000000-0000-0000-0000-000000000001', MGR = '00000000-0000-0000-0000-000000000002', OP2 = '00000000-0000-0000-0000-000000000003'
const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4'

async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE TABLE auth.current(uid uuid);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM auth.current $$;
    CREATE TYPE audit_action AS ENUM ('production_job_start','production_job_correction');
    CREATE TYPE shift_type AS ENUM ('I','II','III');
    CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${OP}','Operator',  'operator',true,null),('${MGR}','Kierownik','manager',true,null),('${OP2}','Jan Kowalski','operator',true,null);
    CREATE TABLE audit_logs(user_id uuid, action audit_action, table_name text, record_id uuid, old_values jsonb, new_values jsonb);
    CREATE TABLE machines(id uuid PRIMARY KEY, name text, code text);
    INSERT INTO machines VALUES('${A3}','Automat 3','A3'),('${A4}','Automat 4','A4');
    CREATE TABLE shifts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), machine_id uuid, operator_1_id uuid, shift_type shift_type, started_at timestamptz DEFAULT now(), ended_at timestamptz);
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text NOT NULL UNIQUE, assortment_name text NOT NULL,
      assortment_length_cm int NOT NULL, label_count int NOT NULL, multiplier int NOT NULL, calculated_qty int NOT NULL, machine_id uuid NOT NULL,
      shift_id uuid, operator_id uuid NOT NULL, shift_type text, started_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'active',
      confirmed_at timestamptz, confirmed_by uuid);
    CREATE UNIQUE INDEX idx_production_jobs_one_active_per_machine ON production_jobs(machine_id) WHERE status = 'active';`)
  const migration = await readFile(new URL('../supabase/migrations/090_production_jobs_by_manager.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  await db.exec(migration) // idempotentna
  return db
}
const as = (db, uid) => db.query('DELETE FROM auth.current').then(() => uid && db.query('INSERT INTO auth.current VALUES($1)', [uid]))
const operatorInsert = (db, machine, order) => db.query(`INSERT INTO production_jobs(order_number, assortment_name, assortment_length_cm, label_count, multiplier, calculated_qty, machine_id, operator_id)
  VALUES($1,'IS PRO 180 cm',180,10,650,6500,$2,'${OP}') RETURNING *`, [order, machine]).then(r => r.rows[0])
const create = (db, machine, order, labels = 200, close = false, assortment = 'IS PRO SAFETY 150 cm') =>
  db.query('SELECT * FROM production_job_create($1,$2,$3,$4,$5)', [machine, order, assortment, labels, close]).then(r => r.rows[0])

test('other machines work as before; on a manager machine the operator cannot start or change an order', async () => {
  const db = await setup()
  try {
    await db.exec(`UPDATE machines SET jobs_by_manager = true WHERE id = '${A4}'`)
    await as(db, OP)
    const j3 = await operatorInsert(db, A3, 'Z/1/12/26')
    await db.query(`UPDATE production_jobs SET order_number='Z/01/12/26' WHERE id=$1`, [j3.id])
    await assert.rejects(operatorInsert(db, A4, 'Z/2/12/26'), /Automat 4 zlecenia zakłada kierownik/)

    await as(db, MGR)
    const j4 = await create(db, A4, 'z/04/12/26')
    await as(db, OP)
    await assert.rejects(db.query(`UPDATE production_jobs SET order_number='Z/05/12/26' WHERE id=$1`, [j4.id]), /zmienia tylko kierownik/)
    await assert.rejects(db.query(`UPDATE production_jobs SET label_count=1, calculated_qty=700 WHERE id=$1`, [j4.id]), /zmienia tylko kierownik/)
    await assert.rejects(db.query(`UPDATE production_jobs SET machine_id='${A3}' WHERE id=$1`, [j4.id]), /prowadzi kierownik/)
    // operator dalej zatwierdza zlecenie
    await db.query(`UPDATE production_jobs SET status='confirmed', confirmed_at=now(), confirmed_by='${OP}' WHERE id=$1`, [j4.id])
    assert.equal((await db.query(`SELECT status FROM production_jobs WHERE id=$1`, [j4.id])).rows[0].status, 'confirmed')
  } finally { await db.close() }
})

test('manager creates the order: normalised number, quantity, shift operator; changeover closes the running order', async () => {
  const db = await setup()
  try {
    await db.exec(`UPDATE machines SET jobs_by_manager = true WHERE id = '${A4}';
      INSERT INTO shifts(machine_id, operator_1_id, shift_type) VALUES ('${A4}','${OP2}','II')`)
    await as(db, MGR)
    const first = await create(db, A4, ' z/04/12/26 ', 200)
    assert.deepEqual([first.order_number, first.calculated_qty, first.multiplier, first.operator_id, first.shift_type, first.status],
      ['Z/04/12/26', 140000, 700, OP2, 'II', 'active'])
    await assert.rejects(create(db, A4, 'Z/05/12/26'), /trwa zlecenie Z\/04\/12\/26.*Zaznacz zakończenie/)
    const second = await create(db, A4, 'Z/05/12/26', 159, true, 'IS PRO SAFETY 180 cm')
    assert.equal(second.calculated_qty, 103350)
    const rows = (await db.query(`SELECT order_number, status, confirmed_by FROM production_jobs ORDER BY order_number`)).rows
    assert.deepEqual(rows.map(r => [r.order_number, r.status]), [['Z/04/12/26', 'confirmed'], ['Z/05/12/26', 'active']])
    assert.equal(rows[0].confirmed_by, MGR)
    await assert.rejects(create(db, A4, 'Z/05/12/26', 1, true), /już istnieje/)
    await assert.rejects(create(db, A4, 'Z/6/13/26', 1, true), /formacie/)
    await assert.rejects(create(db, A4, 'Z/06/12/26', 0, true), /większa od zera/)
    await assert.rejects(create(db, A4, 'Z/06/12/26', 1, true, 'Coś innego'), /asortyment/)
    const audit = (await db.query(`SELECT action, new_values FROM audit_logs ORDER BY action`)).rows
    assert.equal(audit.filter(a => a.action === 'production_job_start').length, 2)
    assert.match(audit.find(a => a.action === 'production_job_correction').new_values.correction_reason, /przezbrojenie/)
    // bez zmiany na automacie operatorem zlecenia jest kierownik
    await db.exec(`UPDATE shifts SET ended_at = now()`)
    assert.equal((await create(db, A3, 'Z/07/12/26')).operator_id, MGR)
  } finally { await db.close() }
})

test('operators cannot use the manager function', async () => {
  const db = await setup()
  try {
    await as(db, OP)
    await assert.rejects(create(db, A4, 'Z/04/12/26'), /tylko kierownik/)
  } finally { await db.close() }
})
