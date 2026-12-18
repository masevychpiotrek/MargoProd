-- Skanowanie półfabrykatów z etykietą miejsca (poka-yoke). Migracja WYŁĄCZNIE dodaje obiekty:
-- istniejące tabele, dane i funkcje zostają bez zmian.
--
-- Przy każdym miejscu (12 półfabrykatów + 8 pozycji drenu) wisi etykieta 65 x 50 mm z kodem Code128
-- PY-<machines.code>-<NN>, gdzie NN = production_job_components.sort_order (01-20), np. PY-A3-01.
-- Operator skanuje etykietę miejsca, potem etykietę półfabrykatu; seria trafia na właściwe miejsce
-- aktywnego zlecenia automatu (pierwszy wpis albo wymiana z historią, jak przy ręcznym wpisie).
-- Każdy skan (także błędny) jest zapisany w production_job_scans; operator po powrocie do stanowiska
-- przegląda skany i potwierdza je („Sprawdziłem”).
--
-- Domyślnie WYŁĄCZONE: globalny przełącznik app_feature_flags.semi_product_scanning (admin) ORAZ
-- włączenie na konkretnym automacie (machine_scan_settings, admin/kierownik).

BEGIN;

INSERT INTO app_feature_flags (key, enabled) VALUES ('semi_product_scanning', false)
ON CONFLICT (key) DO NOTHING;

-- ─── Włączenie na automacie ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS machine_scan_settings (
  machine_id  UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  enabled     BOOLEAN NOT NULL DEFAULT false,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES profiles(id)
);
ALTER TABLE machine_scan_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "machine_scan_settings_read" ON machine_scan_settings;
CREATE POLICY "machine_scan_settings_read" ON machine_scan_settings FOR SELECT USING (auth.uid() IS NOT NULL);
-- Brak polityk zapisu: zmiana wyłącznie przez machine_scan_settings_set().
GRANT SELECT ON machine_scan_settings TO authenticated;

CREATE OR REPLACE FUNCTION machine_scan_settings_set(p_machine UUID, p_enabled BOOLEAN)
RETURNS machine_scan_settings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  old_enabled BOOLEAN;
  r machine_scan_settings;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active AND deleted_at IS NULL AND role::text IN ('admin','manager')
  ) THEN RAISE EXCEPTION 'Brak dostępu.'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'Podaj, czy skanowanie ma być włączone.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM machines WHERE id = p_machine) THEN RAISE EXCEPTION 'Nieznany automat.'; END IF;

  SELECT enabled INTO old_enabled FROM machine_scan_settings WHERE machine_id = p_machine FOR UPDATE;
  INSERT INTO machine_scan_settings (machine_id, enabled, updated_at, updated_by)
  VALUES (p_machine, p_enabled, NOW(), auth.uid())
  ON CONFLICT (machine_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW(), updated_by = auth.uid()
  RETURNING * INTO r;

  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'machine_scan_settings', p_machine,
    jsonb_build_object('enabled', COALESCE(old_enabled, false)), jsonb_build_object('enabled', p_enabled));
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION machine_scan_settings_set(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION machine_scan_settings_set(UUID, BOOLEAN) TO authenticated;

-- ─── Rejestr skanów ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS production_job_scans (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id             UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  job_id                 UUID REFERENCES production_jobs(id) ON DELETE CASCADE,
  component_id           UUID REFERENCES production_job_components(id) ON DELETE CASCADE,
  slot                   INT,
  slot_code              TEXT,
  batch_number           TEXT,
  previous_batch_number  TEXT,
  -- saved = pierwszy wpis, exchanged = wymiana, unchanged = ta sama seria, error = nic nie zapisano
  result                 TEXT NOT NULL CHECK (result IN ('saved','exchanged','unchanged','error')),
  message                TEXT,
  source                 TEXT NOT NULL CHECK (source IN ('scanner','camera')),
  scanned_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  scanned_by             UUID REFERENCES profiles(id),
  acknowledged_at        TIMESTAMPTZ,
  acknowledged_by        UUID REFERENCES profiles(id)
);
CREATE INDEX IF NOT EXISTS idx_production_job_scans_pending
  ON production_job_scans(machine_id, scanned_at) WHERE acknowledged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_production_job_scans_job ON production_job_scans(job_id);

ALTER TABLE production_job_scans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "production_job_scans_read" ON production_job_scans;
CREATE POLICY "production_job_scans_read" ON production_job_scans FOR SELECT USING (auth.uid() IS NOT NULL);
-- Brak polityk zapisu: skany zapisuje production_job_scan_apply(), potwierdza production_job_scans_acknowledge().
GRANT SELECT ON production_job_scans TO authenticated;

CREATE OR REPLACE FUNCTION production_job_scan_require_access()
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active AND deleted_at IS NULL
      AND role::text IN ('operator','manager','admin')
  ) THEN RAISE EXCEPTION 'Brak dostępu.'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION production_job_scan_require_access() FROM PUBLIC;

-- Zapis jednego skanu. p_slot / p_slot_code = zeskanowana wcześniej etykieta miejsca (NULL = seria bez miejsca),
-- p_error = błąd wykryty już w aplikacji (np. etykieta innego automatu) - zapisywany bez zmiany danych zlecenia.
-- Błąd danych NIE przerywa funkcji: skan jest zapisany z result = 'error', żeby operator zobaczył go po powrocie.
CREATE OR REPLACE FUNCTION production_job_scan_apply(
  p_machine UUID, p_slot INT, p_slot_code TEXT, p_batch TEXT, p_source TEXT, p_error TEXT DEFAULT NULL
) RETURNS production_job_scans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_code     TEXT;
  v_job      production_jobs;
  v_comp     production_job_components;
  v_batch    TEXT := NULLIF(LEFT(TRIM(COALESCE(p_batch, '')), 64), '');
  v_slotcode TEXT := NULLIF(LEFT(UPPER(TRIM(COALESCE(p_slot_code, ''))), 32), '');
  v_msg      TEXT;
  v_result   TEXT;
  v_hist     production_job_component_history;
  r          production_job_scans;
BEGIN
  PERFORM production_job_scan_require_access();
  IF p_source IS NULL OR p_source NOT IN ('scanner','camera') THEN RAISE EXCEPTION 'Nieznane źródło skanu.'; END IF;
  SELECT code INTO v_code FROM machines WHERE id = p_machine;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nieznany automat.'; END IF;
  IF NOT COALESCE((SELECT enabled FROM app_feature_flags WHERE key = 'semi_product_scanning'), false)
     OR NOT COALESCE((SELECT enabled FROM machine_scan_settings WHERE machine_id = p_machine), false) THEN
    RAISE EXCEPTION 'Skanowanie półfabrykatów nie jest włączone na tym automacie.';
  END IF;

  -- Jedno aktywne zlecenie na automat (indeks z migracji 045); blokada jak przy wymianie partii.
  SELECT * INTO v_job FROM production_jobs WHERE machine_id = p_machine AND status = 'active' FOR UPDATE;

  IF NULLIF(TRIM(COALESCE(p_error, '')), '') IS NOT NULL THEN
    v_msg := LEFT(TRIM(p_error), 300);
  ELSIF p_slot IS NULL THEN
    v_msg := 'Seria zeskanowana bez etykiety miejsca — nie zapisano. Zeskanuj najpierw etykietę miejsca, potem serię.';
  ELSIF v_slotcode IS DISTINCT FROM ('PY-' || UPPER(v_code) || '-' || LPAD(p_slot::text, 2, '0')) THEN
    v_msg := 'Etykieta miejsca nie należy do tego automatu — nie zapisano.';
  ELSIF v_job.id IS NULL THEN
    v_msg := 'Brak aktywnego zlecenia na automacie (nierozpoczęte albo zatwierdzone) — nie zapisano.';
  ELSIF v_batch IS NULL OR LENGTH(v_batch) < 3 OR v_batch ~ '[[:cntrl:]]' OR UPPER(v_batch) LIKE 'PY-%' THEN
    v_msg := 'To nie jest numer serii półfabrykatu — nie zapisano.';
  ELSE
    SELECT * INTO v_comp FROM production_job_components WHERE job_id = v_job.id AND sort_order = p_slot FOR UPDATE;
    IF NOT FOUND THEN v_msg := format('Zlecenie nie ma miejsca nr %s — nie zapisano.', p_slot); END IF;
  END IF;

  IF v_msg IS NOT NULL THEN
    INSERT INTO production_job_scans (machine_id, job_id, component_id, slot, slot_code, batch_number, result, message, source, scanned_by)
    VALUES (p_machine, v_job.id, v_comp.id, p_slot, v_slotcode, v_batch, 'error', v_msg, p_source, auth.uid())
    RETURNING * INTO r;
    RETURN r;
  END IF;

  IF v_comp.batch_number IS NULL THEN
    v_result := 'saved';
    UPDATE production_job_components SET batch_number = v_batch, status = 'aktywny', entered_at = NOW(), entered_by = auth.uid()
      WHERE id = v_comp.id;
  ELSIF v_comp.batch_number = v_batch THEN
    v_result := 'unchanged';
  ELSE
    v_result := 'exchanged';
    INSERT INTO production_job_component_history (component_id, job_id, previous_batch_number, new_batch_number, changed_by)
    VALUES (v_comp.id, v_job.id, v_comp.batch_number, v_batch, auth.uid()) RETURNING * INTO v_hist;
    UPDATE production_job_components SET batch_number = v_batch, status = 'aktywny', entered_at = v_hist.changed_at, entered_by = auth.uid()
      WHERE id = v_comp.id;
  END IF;

  IF v_result <> 'unchanged' THEN
    INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
    VALUES (auth.uid(), 'production_job_component_update', 'production_job_components', v_comp.id,
      CASE WHEN v_comp.batch_number IS NULL THEN NULL ELSE jsonb_build_object('batch_number', v_comp.batch_number) END,
      jsonb_build_object('batch_number', v_batch, 'source', 'scan_' || p_source, 'slot_code', v_slotcode));
  END IF;

  INSERT INTO production_job_scans (machine_id, job_id, component_id, slot, slot_code, batch_number, previous_batch_number, result, source, scanned_by)
  VALUES (p_machine, v_job.id, v_comp.id, p_slot, v_slotcode, v_batch,
    CASE WHEN v_result = 'exchanged' THEN v_comp.batch_number END, v_result, p_source, auth.uid())
  RETURNING * INTO r;
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_scan_apply(UUID, INT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_scan_apply(UUID, INT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- „Sprawdziłem”: potwierdza dokładnie te skany, które operator widział na ekranie.
CREATE OR REPLACE FUNCTION production_job_scans_acknowledge(p_ids UUID[])
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  PERFORM production_job_scan_require_access();
  UPDATE production_job_scans SET acknowledged_at = NOW(), acknowledged_by = auth.uid()
    WHERE id = ANY (COALESCE(p_ids, ARRAY[]::UUID[])) AND acknowledged_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION production_job_scans_acknowledge(UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_scans_acknowledge(UUID[]) TO authenticated;

COMMIT;
