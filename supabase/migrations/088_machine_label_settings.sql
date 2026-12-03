-- Etykiety / pojemniki włączane osobno dla każdego automatu (np. najpierw tylko jeden do testów).
--   enabled        - czy na tym automacie operator widzi panel „Pojemniki” (oprócz globalnego przełącznika 087),
--   series_prefix  - litera automatu w serii (A, B, ...) - OPCJONALNA; bez litery seria to XXXYY, z literą Z-XXXYY,
--   current_day    - bieżący dzień produkcyjny automatu (XXX). Kierownik/admin nadaje numer początkowy,
--                    operator przechodzi na kolejny dzień przyciskiem (zawsze o +1, nigdy wstecz).
-- Zabezpieczenia przed duplikatami: unikalna seria w całej bazie, blokada drugiego pojemnika na tym samym
-- automacie w ciągu 30 s (podwójne kliknięcie / dwa tablety), kontrola dnia wyświetlanego operatorowi,
-- licznik ponownych wydruków (etykieta oznaczona „KOPIA”).

BEGIN;

CREATE TABLE IF NOT EXISTS machine_label_settings (
  machine_id     UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  enabled        BOOLEAN NOT NULL DEFAULT false,
  series_prefix  TEXT CHECK (series_prefix IS NULL OR series_prefix ~ '^[A-Z]$'),
  current_day    INT CHECK (current_day IS NULL OR current_day BETWEEN 1 AND 9999),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     UUID REFERENCES profiles(id),
  CHECK (NOT enabled OR current_day IS NOT NULL)
);
ALTER TABLE machine_label_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "machine_label_settings_read" ON machine_label_settings;
CREATE POLICY "machine_label_settings_read" ON machine_label_settings FOR SELECT USING (auth.uid() IS NOT NULL);
-- Brak polityk zapisu: zmiany wyłącznie przez funkcje poniżej.
GRANT SELECT ON machine_label_settings TO authenticated;

ALTER TABLE production_job_containers ADD COLUMN IF NOT EXISTS reprint_count INT NOT NULL DEFAULT 0;
ALTER TABLE production_job_containers ADD COLUMN IF NOT EXISTS last_reprinted_at TIMESTAMPTZ;
-- Ta sama seria nie może się powtórzyć nigdzie (np. dwa automaty bez litery z tym samym dniem).
CREATE UNIQUE INDEX IF NOT EXISTS idx_production_job_containers_series ON production_job_containers(series_number);

CREATE OR REPLACE FUNCTION production_label_series(p_prefix TEXT, p_day INT, p_container INT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN COALESCE(p_prefix, '') = '' THEN '' ELSE p_prefix || '-' END ||
    CASE WHEN p_day < 1000 THEN LPAD(p_day::text, 3, '0') ELSE p_day::text END ||
    CASE WHEN p_container < 100 THEN LPAD(p_container::text, 2, '0') ELSE p_container::text END
$$;

CREATE OR REPLACE FUNCTION production_label_require_role(p_roles TEXT[])
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active AND deleted_at IS NULL AND role::text = ANY (p_roles)
  ) THEN RAISE EXCEPTION 'Brak dostępu.'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION production_label_require_role(TEXT[]) FROM PUBLIC;

-- ─── Konfiguracja automatu (admin / kierownik) ────────────────────────────
CREATE OR REPLACE FUNCTION machine_label_settings_set(p_machine UUID, p_enabled BOOLEAN, p_prefix TEXT, p_day INT)
RETURNS machine_label_settings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_prefix TEXT := NULLIF(UPPER(TRIM(COALESCE(p_prefix, ''))), '');
  v_last_day INT;
  old_row machine_label_settings;
  r machine_label_settings;
BEGIN
  PERFORM production_label_require_role(ARRAY['admin','manager']);
  IF NOT EXISTS (SELECT 1 FROM machines WHERE id = p_machine) THEN RAISE EXCEPTION 'Nieznany automat.'; END IF;
  IF v_prefix IS NOT NULL AND v_prefix !~ '^[A-Z]$' THEN
    RAISE EXCEPTION 'Litera automatu to jedna litera A–Z albo puste pole (seria bez litery).';
  END IF;
  IF p_day IS NOT NULL AND (p_day < 1 OR p_day > 9999) THEN RAISE EXCEPTION 'Dzień produkcyjny musi być w zakresie 1–9999.'; END IF;
  IF p_enabled AND p_day IS NULL THEN RAISE EXCEPTION 'Przed włączeniem podaj początkowy dzień produkcyjny (XXX).'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('production_job_container:' || p_machine::text));
  SELECT MAX(production_day) INTO v_last_day FROM production_job_containers WHERE machine_id = p_machine;
  IF p_day IS NOT NULL AND v_last_day IS NOT NULL AND p_day < v_last_day THEN
    RAISE EXCEPTION 'Dzień % jest mniejszy niż ostatnio użyty na tym automacie (%). Numeracja nie może się cofać.', p_day, v_last_day;
  END IF;

  SELECT * INTO old_row FROM machine_label_settings WHERE machine_id = p_machine FOR UPDATE;
  INSERT INTO machine_label_settings (machine_id, enabled, series_prefix, current_day, updated_at, updated_by)
  VALUES (p_machine, p_enabled, v_prefix, p_day, NOW(), auth.uid())
  ON CONFLICT (machine_id) DO UPDATE SET enabled = EXCLUDED.enabled, series_prefix = EXCLUDED.series_prefix,
    current_day = EXCLUDED.current_day, updated_at = NOW(), updated_by = auth.uid()
  RETURNING * INTO r;

  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'machine_label_settings', p_machine,
    CASE WHEN old_row.machine_id IS NULL THEN NULL
      ELSE jsonb_build_object('enabled', old_row.enabled, 'series_prefix', old_row.series_prefix, 'current_day', old_row.current_day) END,
    jsonb_build_object('enabled', r.enabled, 'series_prefix', r.series_prefix, 'current_day', r.current_day));
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION machine_label_settings_set(UUID, BOOLEAN, TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION machine_label_settings_set(UUID, BOOLEAN, TEXT, INT) TO authenticated;

-- ─── Stan dla operatora: bieżący dzień i następna seria ───────────────────
CREATE OR REPLACE FUNCTION production_label_status(p_machine UUID)
RETURNS TABLE(enabled BOOLEAN, series_prefix TEXT, current_day INT, day_containers INT, next_series TEXT, last_series TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.enabled, s.series_prefix, s.current_day,
    (SELECT COUNT(*)::int FROM production_job_containers c WHERE c.machine_id = s.machine_id AND c.production_day = s.current_day),
    CASE WHEN s.current_day IS NULL THEN NULL ELSE production_label_series(s.series_prefix, s.current_day,
      (SELECT COALESCE(MAX(c.container_no), 0) + 1 FROM production_job_containers c
        WHERE c.machine_id = s.machine_id AND c.production_day = s.current_day)) END,
    (SELECT c.series_number FROM production_job_containers c WHERE c.machine_id = s.machine_id
      ORDER BY c.production_day DESC, c.container_no DESC LIMIT 1)
  FROM machine_label_settings s WHERE s.machine_id = p_machine AND auth.uid() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION production_label_status(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_label_status(UUID) TO authenticated;

-- ─── Operator: kolejny dzień produkcyjny (zawsze +1) ──────────────────────
CREATE OR REPLACE FUNCTION production_label_next_day(p_machine UUID, p_expected_day INT)
RETURNS machine_label_settings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s machine_label_settings;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  PERFORM pg_advisory_xact_lock(hashtext('production_job_container:' || p_machine::text));
  SELECT * INTO s FROM machine_label_settings WHERE machine_id = p_machine FOR UPDATE;
  IF NOT FOUND OR NOT s.enabled THEN RAISE EXCEPTION 'Etykiety nie są włączone na tym automacie.'; END IF;
  -- Podwójne kliknięcie / drugi tablet: dzień zmienił się od wyświetlenia ekranu.
  IF s.current_day IS DISTINCT FROM p_expected_day THEN
    RAISE EXCEPTION 'Dzień produkcyjny został już zmieniony (teraz %). Odśwież ekran.', s.current_day;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM production_job_containers WHERE machine_id = p_machine AND production_day = s.current_day) THEN
    RAISE EXCEPTION 'Na dzień % nie nadano jeszcze żadnego pojemnika — nie trzeba zmieniać dnia.', s.current_day;
  END IF;
  IF s.current_day >= 9999 THEN RAISE EXCEPTION 'Osiągnięto maksymalny numer dnia (9999).'; END IF;

  UPDATE machine_label_settings SET current_day = current_day + 1, updated_at = NOW(), updated_by = auth.uid()
    WHERE machine_id = p_machine RETURNING * INTO s;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'machine_label_settings', p_machine,
    jsonb_build_object('current_day', p_expected_day), jsonb_build_object('current_day', s.current_day));
  RETURN s;
END;
$$;
REVOKE ALL ON FUNCTION production_label_next_day(UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_label_next_day(UUID, INT) TO authenticated;

-- ─── Nowy pojemnik: dzień z konfiguracji automatu, litera opcjonalna ──────
-- p_day = dzień, który operator widział na ekranie; musi się zgadzać z bieżącym dniem automatu.
CREATE OR REPLACE FUNCTION production_job_start_container(p_job UUID, p_day INT)
RETURNS production_job_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  j production_jobs;
  s machine_label_settings;
  v_label INT;
  v_container INT;
  v_series TEXT;
  v_recent production_job_containers;
  r production_job_containers;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);

  SELECT * INTO j FROM production_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.status <> 'active' THEN RAISE EXCEPTION 'Zlecenie nie jest aktywne. Odśwież ekran.'; END IF;

  -- Jeden automat naraz - dwa równoczesne kliknięcia nie dostaną tego samego numeru pojemnika.
  PERFORM pg_advisory_xact_lock(hashtext('production_job_container:' || j.machine_id::text));

  SELECT * INTO s FROM machine_label_settings WHERE machine_id = j.machine_id;
  IF NOT FOUND OR NOT s.enabled OR s.current_day IS NULL THEN
    RAISE EXCEPTION 'Etykiety nie są włączone na tym automacie (Panel admina → Konfiguracja maszyn).';
  END IF;
  IF p_day IS DISTINCT FROM s.current_day THEN
    RAISE EXCEPTION 'Bieżący dzień produkcyjny automatu to % — odśwież ekran i sprawdź serię przed drukiem.', s.current_day;
  END IF;

  SELECT * INTO v_recent FROM production_job_containers
    WHERE machine_id = j.machine_id AND created_at > NOW() - INTERVAL '30 seconds'
    ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Pojemnik % nadano przed chwilą. Jeśli etykieta się nie wydrukowała, użyj „Drukuj ponownie” zamiast nadawać nową serię.',
      v_recent.series_number;
  END IF;

  SELECT COALESCE(MAX(label_no), 0) + 1 INTO v_label FROM production_job_containers WHERE job_id = j.id;
  IF v_label > j.label_count THEN
    RAISE EXCEPTION 'Wykorzystano wszystkie etykiety zlecenia (%). Jeśli potrzeba więcej, kierownik musi skorygować liczbę etykiet.', j.label_count;
  END IF;

  SELECT COALESCE(MAX(container_no), 0) + 1 INTO v_container
    FROM production_job_containers WHERE machine_id = j.machine_id AND production_day = s.current_day;
  v_series := production_label_series(s.series_prefix, s.current_day, v_container);
  IF EXISTS (SELECT 1 FROM production_job_containers WHERE series_number = v_series) THEN
    RAISE EXCEPTION 'Seria % już istnieje (nadana na innym automacie). Ustaw literę automatu w konfiguracji maszyn.', v_series;
  END IF;

  INSERT INTO production_job_containers
    (job_id, machine_id, label_no, production_day, container_no, series_number, batches, operator_id, shift_id)
  VALUES (
    j.id, j.machine_id, v_label, s.current_day, v_container, v_series,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'component_label', c.component_label, 'is_dren', c.is_dren,
        'batch_number', c.batch_number, 'sort_order', c.sort_order) ORDER BY c.sort_order)
      FROM production_job_components c WHERE c.job_id = j.id
    ), '[]'::jsonb),
    auth.uid(), j.shift_id
  ) RETURNING * INTO r;
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_start_container(UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_start_container(UUID, INT) TO authenticated;

-- ─── Ponowny wydruk: licznik, etykieta oznaczona „KOPIA” ─────────────────
CREATE OR REPLACE FUNCTION production_job_container_reprinted(p_container UUID)
RETURNS production_job_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r production_job_containers;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  UPDATE production_job_containers SET reprint_count = reprint_count + 1, last_reprinted_at = NOW()
    WHERE id = p_container RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nie znaleziono pojemnika.'; END IF;
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_container_reprinted(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_container_reprinted(UUID) TO authenticated;

COMMIT;
