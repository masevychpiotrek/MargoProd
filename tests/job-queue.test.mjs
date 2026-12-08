import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const OP = '00000000-0000-0000-0000-000000000001', MGR = '00000000-0000-0000-0000-000000000002', OP2 = '00000000-0000-0000-0000-000000000003'
const A3 = '00000000-0000-0000-0000-0000000000a3', A4 = '00000000-0000-0000-0000-0000000000a4'
const sql = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8')

// Baza po migracjach 090 i 094 (kolejka zleceń).
async function setup() {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE TABLE auth.current(uid uuid);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM auth.current $$;
    CREATE TYPE audit_action AS ENUM ('production_job_start','production_job_correction','config_change');
    CREATE TYPE shift_type AS ENUM ('I','II','III');
    CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${OP}','Operator','operator',true,null),('${MGR}','Kierownik','manager',true,null),('${OP2}','Jan Kowalski','operator',true,null);
    CREATE TABLE audit_logs(user_id uuid, action audit_action, table_name text, record_id uuid, old_values jsonb, new_values jsonb);
    CREATE TABLE machines(id uuid PRIMARY KEY, name text, code text);
    INSERT INTO machines VALUES('${A3}','Automat 3','A3'),('${A4}','Automat 4','A4');
    CREATE TABLE shifts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), machine_id uuid, operator_1_id uuid, operator_2_id uuid, shift_type shift_type,
      started_at timestamptz DEFAULT now(), ended_at timestamptz);
    CREATE TABLE production_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text NOT NULL UNIQUE, assortment_name text NOT NULL,
      assortment_length_cm int NOT NULL, label_count int NOT NULL, multiplier int NOT NULL, calculated_qty int NOT NULL, machine_id uuid NOT NULL,
      shift_id uuid, operator_id uuid NOT NULL, shift_type text, started_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'active',
      confirmed_at timestamptz, confirmed_by uuid);
    CREATE UNIQUE INDEX idx_production_jobs_one_active_per_machine ON production_jobs(machine_id) WHERE status = 'active';`)
  await db.exec(await sql('090_production_jobs_by_manager.sql'))
  await db.exec(await sql('094_production_job_queue.sql'))
  await db.exec(await sql('094_production_job_queue.sql'))   // idempotentna
  await db.exec(`UPDATE machines SET jobs_by_manager = true WHERE id = '${A4}';
    INSERT INTO shifts(machine_id, operator_1_id, shift_type) VALUES ('${A4}','${OP}','I')`)
  return db
}
const as = (db, uid) => db.query('DELETE FROM auth.current').then(() => uid && db.query('INSERT INTO auth.current VALUES($1)', [uid]))
const add = (db, order, labels = 100, machine = A4, assortment = 'IS PRO 150 cm') =>
  db.query('SELECT * FROM production_job_queue_add($1,$2,$3,$4)', [machine, order, assortment, labels]).then(r => r.rows[0])
const queue = (db, machine = A4) => db.query('SELECT order_number FROM production_job_queue WHERE machine_id = $1 ORDER BY position', [machine]).then(r => r.rows.map(x => x.order_number))
const startQ = (db, id, close = false) => db.query('SELECT * FROM production_job_queue_start($1,$2)', [id, close]).then(r => r.rows[0])
const create = (db, order, close = false) => db.query(`SELECT * FROM production_job_create($1,$2,'IS PRO 180 cm',10,$3)`, [A4, order, close]).then(r => r.rows[0])
const idOf = (db, order) => db.query('SELECT id FROM production_job_queue WHERE order_number = $1', [order]).then(r => r.rows[0].id)

test('manager plans the queue: add, validate, reorder, remove; operator cannot change it', async () => {
  const db = await setup()
  try {
    await as(db, MGR)
    const first = await add(db, ' z/10/12/26 ')
    assert.equal(first.order_number, 'Z/10/12/26')
    await add(db, 'Z/11/12/26')
    await add(db, 'Z/12/12/26', 50, A4, 'IS PRO SAFETY 180 cm')
    await assert.rejects(add(db, 'Z/11/12/26'), /jest już w kolejce/)
    await assert.rejects(add(db, 'Z/13/13/26'), /formacie/)
    await assert.rejects(add(db, 'Z/13/12/26', 0), /większa od zera/)
    await assert.rejects(add(db, 'Z/13/12/26', 5, A4, 'Inne'), /asortyment/)
    await create(db, 'Z/09/12/26')
    await assert.rejects(add(db, 'Z/09/12/26'), /już istnieje/)
    // zlecenia z kolejki nie da się założyć „obok” kolejki
    await assert.rejects(create(db, 'Z/11/12/26', true), /czeka w kolejce/)

    await db.query('SELECT production_job_queue_move($1,-1)', [await idOf(db, 'Z/12/12/26')])
    assert.deepEqual(await queue(db), ['Z/10/12/26', 'Z/12/12/26', 'Z/11/12/26'])
    await db.query('SELECT production_job_queue_move($1,-1)', [await idOf(db, 'Z/10/12/26')])   // już pierwsze - bez zmian
    await db.query('SELECT production_job_queue_move($1,1)', [await idOf(db, 'Z/10/12/26')])
    assert.deepEqual(await queue(db), ['Z/12/12/26', 'Z/10/12/26', 'Z/11/12/26'])
    await db.query('SELECT production_job_queue_remove($1)', [await idOf(db, 'Z/11/12/26')])
    assert.deepEqual(await queue(db), ['Z/12/12/26', 'Z/10/12/26'])

    await as(db, OP)
    await assert.rejects(create(db, 'Z/21/12/26'), /tylko kierownik/)   // flaga kolejki nigdy nieustawiona (NULL)
    await assert.rejects(add(db, 'Z/20/12/26'), /prowadzi kierownik/)
    await assert.rejects(db.query('SELECT production_job_queue_remove($1)', [await idOf(db, 'Z/10/12/26')]), /prowadzi kierownik/)
    await assert.rejects(db.query('SELECT production_job_queue_move($1,-1)', [await idOf(db, 'Z/10/12/26')]), /prowadzi kierownik/)
    const audit = (await db.query(`SELECT new_values->>'event' e FROM audit_logs WHERE table_name = 'production_job_queue'`)).rows.map(r => r.e)
    assert.deepEqual(audit.sort(), ['queue_add', 'queue_add', 'queue_add', 'queue_remove'])
  } finally { await db.close() }
})

test('operator starts only the first queued order, after the running one is confirmed, on their own machine', async () => {
  const db = await setup()
  try {
    await as(db, MGR)
    const running = await create(db, 'Z/09/12/26')
    await add(db, 'Z/10/12/26', 200)
    await add(db, 'Z/11/12/26')
    await as(db, OP)
    await assert.rejects(startQ(db, await idOf(db, 'Z/11/12/26')), /Najpierw rozpocznij pierwsze/)
    await assert.rejects(startQ(db, await idOf(db, 'Z/10/12/26'), true), /trwa zlecenie Z\/09\/12\/26/)   // operator nie przezbraja
    await db.query(`UPDATE production_jobs SET status='confirmed' WHERE id=$1`, [running.id])
    await as(db, OP2)   // operator bez zmiany na tym automacie
    await assert.rejects(startQ(db, await idOf(db, 'Z/10/12/26')), /operator zmiany na tym automacie/)
    await as(db, OP)
    const job = await startQ(db, await idOf(db, 'Z/10/12/26'))
    assert.deepEqual([job.order_number, job.status, job.calculated_qty, job.operator_id, job.shift_type], ['Z/10/12/26', 'active', 140000, OP, 'I'])
    assert.deepEqual(await queue(db), ['Z/11/12/26'])
    // poza kolejką operator dalej nie zakłada zleceń na automacie kierownika
    await assert.rejects(create(db, 'Z/30/12/26'), /tylko kierownik/)
    await assert.rejects(db.query(`INSERT INTO production_jobs(order_number, assortment_name, assortment_length_cm, label_count, multiplier, calculated_qty, machine_id, operator_id)
      VALUES('Z/31/12/26','IS PRO 180 cm',180,1,650,650,'${A4}','${OP}')`), /zlecenia zakłada kierownik/)
    const log = (await db.query(`SELECT new_values FROM audit_logs WHERE action = 'production_job_start' AND new_values->>'order_number' = 'Z/10/12/26'`)).rows[0].new_values
    assert.deepEqual([log.from_queue, log.created_by_manager], [true, false])
  } finally { await db.close() }
})

test('manager starts any queued order now, closing the running one (changeover)', async () => {
  const db = await setup()
  try {
    await as(db, MGR)
    await create(db, 'Z/09/12/26')
    await add(db, 'Z/10/12/26')
    await add(db, 'Z/11/12/26', 30)
    await assert.rejects(startQ(db, await idOf(db, 'Z/11/12/26')), /Zaznacz zakończenie/)
    const job = await startQ(db, await idOf(db, 'Z/11/12/26'), true)
    assert.equal(job.order_number, 'Z/11/12/26')
    const rows = (await db.query(`SELECT order_number, status FROM production_jobs ORDER BY order_number`)).rows
    assert.deepEqual(rows.map(r => [r.order_number, r.status]), [['Z/09/12/26', 'confirmed'], ['Z/11/12/26', 'active']])
    assert.deepEqual(await queue(db), ['Z/10/12/26'])
    await assert.rejects(startQ(db, job.id), /nie ma już w kolejce/)
  } finally { await db.close() }
})
