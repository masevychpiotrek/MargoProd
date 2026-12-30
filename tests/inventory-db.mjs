import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

export const boss = '00000000-0000-0000-0000-000000000003', operator = '00000000-0000-0000-0000-000000000001'
const A3 = '00000000-0000-0000-0000-0000000000a3', JOB = '00000000-0000-0000-0000-000000000010'

/** Baza w pamięci z prawdziwą migracją 102. Zestawy 39149-39151 i 04101, komory 04101 i 04102. */
export async function inventoryDb({ chambers = true } = {}) {
  const db = new PGlite()
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE TABLE test_user(id uuid); INSERT INTO test_user VALUES('${boss}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.test_user $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_active boolean, deleted_at timestamptz);
    INSERT INTO profiles VALUES('${boss}','manager',true,null),('${operator}','operator',true,null);
    CREATE TYPE audit_action AS ENUM ('config_change');
    CREATE TABLE audit_logs(user_id uuid, action audit_action, table_name text, record_id uuid, old_values jsonb, new_values jsonb);
    CREATE FUNCTION production_label_require_role(p_roles text[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = ANY(p_roles)) THEN RAISE EXCEPTION 'Brak dostępu.'; END IF; END $$;
    CREATE TABLE production_jobs(id uuid PRIMARY KEY, order_number text UNIQUE, assortment_name text, multiplier int, started_at timestamptz DEFAULT now());
    CREATE TABLE production_job_containers(id uuid DEFAULT gen_random_uuid(), job_id uuid, series_number text UNIQUE);
    INSERT INTO production_jobs VALUES('${JOB}','Z/60/12/26','IS PRO 150 cm',700);
    INSERT INTO production_job_containers(job_id, series_number) SELECT '${JOB}', unnest(ARRAY['39149','39150','39151','04101']);`)
  if (chambers) await db.exec(`CREATE TABLE chamber_machine_settings(machine_id uuid PRIMARY KEY, pieces_per_container int);
    CREATE TABLE chamber_containers(id uuid DEFAULT gen_random_uuid(), machine_id uuid, series_number text UNIQUE, quantity int);
    INSERT INTO chamber_machine_settings VALUES('${A3}',500);
    INSERT INTO chamber_containers(machine_id, series_number, quantity) VALUES('${A3}','04101',480),('${A3}','04102',null);`)
  for (const name of ['102_inventory', '103_inventory_labels', '104_inventory_status']) {
    const migration = await readFile(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration) // idempotentna
  }
  return db
}
