import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

test('label printing flag starts OFF and only an active admin can switch it, with an audit entry', async () => {
  const db = new PGlite()
  const actor = '00000000-0000-0000-0000-000000000001'
  try {
    await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
      CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
      INSERT INTO profiles VALUES('${actor}','manager',true,null);
      CREATE TYPE audit_action AS ENUM ('config_change');
      CREATE TABLE audit_logs(user_id uuid, action audit_action, table_name text, record_id uuid, old_values jsonb, new_values jsonb);`)
    const migration = await readFile(new URL('../supabase/migrations/087_app_feature_flags.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration) // idempotentna - ponowne uruchomienie nie zmienia stanu
    const flag = async () => (await db.query(`SELECT enabled FROM app_feature_flags WHERE key='label_printing'`)).rows[0].enabled
    const set = value => db.query('SELECT * FROM app_feature_flag_set($1,$2)', ['label_printing', value])

    assert.equal(await flag(), false)
    await assert.rejects(set(true), /Tylko administrator/)
    assert.equal(await flag(), false)

    await db.exec(`UPDATE profiles SET role='admin'`)
    await set(true)
    assert.equal(await flag(), true)
    await db.exec(migration)
    assert.equal(await flag(), true, 'ponowne uruchomienie migracji nie może wyłączyć włączonej funkcji')

    const audit = (await db.query('SELECT * FROM audit_logs')).rows
    assert.equal(audit.length, 1)
    assert.deepEqual([audit[0].old_values.enabled, audit[0].new_values.enabled], [false, true])

    await assert.rejects(db.query('SELECT * FROM app_feature_flag_set($1,$2)', ['nieznana', true]), /Nieznana funkcja/)
    await db.exec(`UPDATE profiles SET is_active=false`)
    await assert.rejects(set(false), /Tylko administrator/)
  } finally { await db.close() }
})
