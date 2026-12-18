import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const sql = f => readFile(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8')

test('BI line: existing data stays IS PRO, BI machines are separated and guarded', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      CREATE TYPE user_role AS ENUM ('operator', 'manager', 'admin');
      CREATE TABLE profiles(id uuid PRIMARY KEY, role user_role NOT NULL, operator_line text);
      CREATE TABLE machines(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, code text NOT NULL UNIQUE,
        department text NOT NULL DEFAULT 'Montaż Automatyczny', target_per_hour int NOT NULL DEFAULT 3200, is_active boolean NOT NULL DEFAULT true,
        description text, deleted_at timestamptz);
      CREATE TABLE assortments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, code text, is_active boolean DEFAULT true, sort_order int DEFAULT 0);
      CREATE TABLE shifts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), machine_id uuid REFERENCES machines(id), operator_1_id uuid, operator_2_id uuid);
      CREATE TABLE is_pro_segments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shift_id uuid REFERENCES shifts(id), assortment_id uuid REFERENCES assortments(id));
      CREATE TABLE issue_presets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), machine_id uuid REFERENCES machines(id), report_type text, code text, label text,
        icon text, options text[] DEFAULT '{}', station_hints int[] DEFAULT '{}', station_mode text, needs_note boolean, sort_order int, is_active boolean DEFAULT true);
      CREATE UNIQUE INDEX ON issue_presets (COALESCE(machine_id, '00000000-0000-0000-0000-000000000000'::uuid), report_type, code);
      INSERT INTO machines(name, code) VALUES ('Automat 3', 'A3');
      INSERT INTO assortments(name, code) VALUES ('IS PRO 150 cm', 'ISP150');
      INSERT INTO profiles VALUES ('00000000-0000-0000-0000-00000000000a', 'operator', NULL), ('00000000-0000-0000-0000-00000000000b', 'operator', 'bi'),
        ('00000000-0000-0000-0000-00000000000c', 'manager', NULL);
    `)
    await db.exec(await sql('098_bi_line.sql'))
    await db.exec(await sql('098_bi_line.sql')) // re-run is safe

    const machines = (await db.query('SELECT code, line, is_active, target_per_hour FROM machines ORDER BY code')).rows
    assert.deepEqual(machines, [
      { code: 'A3', line: 'is_pro', is_active: true, target_per_hour: 3200 },
      { code: 'BI1', line: 'bi', is_active: true, target_per_hour: 1000 },
      { code: 'BI2', line: 'bi', is_active: false, target_per_hour: 1000 },
    ])
    assert.deepEqual((await db.query('SELECT code, line FROM assortments ORDER BY code')).rows, [{ code: 'BI', line: 'bi' }, { code: 'ISP150', line: 'is_pro' }])
    assert.equal((await db.query("SELECT count(*)::int n FROM issue_presets p JOIN machines m ON m.id = p.machine_id WHERE m.code = 'BI1'")).rows[0].n, 8)

    const id = async code => (await db.query('SELECT id FROM machines WHERE code = $1', [code])).rows[0].id
    const asrt = async code => (await db.query('SELECT id FROM assortments WHERE code = $1', [code])).rows[0].id
    const [a3, bi1] = [await id('A3'), await id('BI1')]
    const isOp = '00000000-0000-0000-0000-00000000000a', biOp = '00000000-0000-0000-0000-00000000000b', mgr = '00000000-0000-0000-0000-00000000000c'
    const shift = async (m, op1, op2 = null) => (await db.query('INSERT INTO shifts(machine_id, operator_1_id, operator_2_id) VALUES ($1,$2,$3) RETURNING id', [m, op1, op2])).rows[0].id

    const isShift = await shift(a3, isOp)
    const biShift = await shift(bi1, biOp)
    await shift(bi1, mgr) // non-operators are not restricted
    await assert.rejects(shift(bi1, isOp), /swojej linii/)
    await assert.rejects(shift(a3, biOp), /swojej linii/)
    await assert.rejects(shift(bi1, biOp, isOp), /swojej linii/)

    await db.query('INSERT INTO is_pro_segments(shift_id, assortment_id) VALUES ($1, $2)', [isShift, await asrt('ISP150')])
    await db.query('INSERT INTO is_pro_segments(shift_id, assortment_id) VALUES ($1, $2)', [biShift, await asrt('BI')])
    await assert.rejects(db.query('INSERT INTO is_pro_segments(shift_id, assortment_id) VALUES ($1, $2)', [biShift, await asrt('ISP150')]), /linii tej maszyny/)
    await assert.rejects(db.query('INSERT INTO is_pro_segments(shift_id, assortment_id) VALUES ($1, $2)', [isShift, await asrt('BI')]), /linii tej maszyny/)
    await assert.rejects(db.query("UPDATE machines SET line = 'other' WHERE id = $1", [a3]), /machines_line_check/)
  } finally { await db.close() }
})
