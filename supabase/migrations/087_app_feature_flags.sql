-- Przełączniki funkcji włączane przez admina (np. drukowanie etykiet TSC). Domyślnie WYŁĄCZONE:
-- dopóki admin nie kliknie „Uruchom”, funkcja nie istnieje w aplikacji dla nikogo.

BEGIN;

CREATE TABLE IF NOT EXISTS app_feature_flags (
  key         TEXT PRIMARY KEY,
  enabled     BOOLEAN NOT NULL DEFAULT false,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES profiles(id)
);

INSERT INTO app_feature_flags (key, enabled) VALUES ('label_printing', false)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE app_feature_flags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "app_feature_flags_read" ON app_feature_flags;
CREATE POLICY "app_feature_flags_read" ON app_feature_flags FOR SELECT USING (auth.uid() IS NOT NULL);
-- Brak polityk zapisu: zmiana wyłącznie przez app_feature_flag_set() (tylko admin, z wpisem w audycie).
GRANT SELECT ON app_feature_flags TO authenticated;

CREATE OR REPLACE FUNCTION app_feature_flag_set(p_key TEXT, p_enabled BOOLEAN)
RETURNS app_feature_flags
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  old_enabled BOOLEAN;
  r app_feature_flags;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text = 'admin' AND is_active AND deleted_at IS NULL
  ) THEN RAISE EXCEPTION 'Tylko administrator może zmieniać przełączniki funkcji.'; END IF;

  SELECT enabled INTO old_enabled FROM app_feature_flags WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nieznana funkcja: %', p_key; END IF;

  UPDATE app_feature_flags SET enabled = p_enabled, updated_at = NOW(), updated_by = auth.uid()
    WHERE key = p_key RETURNING * INTO r;

  INSERT INTO audit_logs (user_id, action, table_name, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'app_feature_flags',
    jsonb_build_object('key', p_key, 'enabled', old_enabled),
    jsonb_build_object('key', p_key, 'enabled', p_enabled));
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION app_feature_flag_set(TEXT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_feature_flag_set(TEXT, BOOLEAN) TO authenticated;

COMMIT;
