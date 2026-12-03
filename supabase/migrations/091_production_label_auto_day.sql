-- Dzień produkcyjny serii (XXX w serii XXXYY) zmienia się SAM.
-- Dzień produkcyjny trwa od 06:00 do 06:00 następnego dnia (zmiany I, II i III). Pierwszy pojemnik nadany
-- po 06:00 - jeśli ostatni pojemnik bieżącego dnia był nadany przed tą 06:00 - dostaje kolejny numer dnia (+1).
-- Gdy na zmianie I nie ma produkcji, numer zmienia się dopiero przy pierwszym pojemniku na zmianie II albo III.
-- Dni bez produkcji nie zużywają numerów (XXX to licznik dni produkcyjnych, nie data).
-- Operator nie zmienia już dnia ręcznie (przycisk „+1” usunięty); poprawić numer może kierownik/admin
-- w ustawieniach etykiet automatu (machine_label_settings_set - bez zmian, nie mniejszy niż ostatnio użyty).

BEGIN;

-- Bieżąca chwila - osobna funkcja, żeby testy mogły ją podmienić.
CREATE OR REPLACE FUNCTION production_label_now() RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS $$ SELECT now() $$;

-- Data dnia produkcyjnego, do którego należy chwila (06:00 - 06:00, czas polski).
CREATE OR REPLACE FUNCTION production_label_window(p_at TIMESTAMPTZ) RETURNS DATE
LANGUAGE sql STABLE AS $$ SELECT ((p_at AT TIME ZONE 'Europe/Warsaw') - INTERVAL '6 hours')::date $$;

-- Numer dnia, który dostanie NASTĘPNY pojemnik automatu.
CREATE OR REPLACE FUNCTION production_label_effective_day(p_machine UUID) RETURNS INT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN s.current_day IS NULL THEN NULL
    WHEN s.current_day < 9999 AND production_label_window(last.created_at) < production_label_window(production_label_now())
      THEN s.current_day + 1
    ELSE s.current_day END
  FROM machine_label_settings s
  LEFT JOIN LATERAL (
    SELECT MAX(c.created_at) AS created_at FROM production_job_containers c
     WHERE c.machine_id = s.machine_id AND c.production_day = s.current_day
  ) last ON true
  WHERE s.machine_id = p_machine
$$;
REVOKE ALL ON FUNCTION production_label_effective_day(UUID) FROM PUBLIC;

-- ─── Stan dla operatora: dzień i seria, jakie dostanie następny pojemnik ──
CREATE OR REPLACE FUNCTION production_label_status(p_machine UUID)
RETURNS TABLE(enabled BOOLEAN, series_prefix TEXT, current_day INT, day_containers INT, next_series TEXT, last_series TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.enabled, s.series_prefix, d.day,
    (SELECT COUNT(*)::int FROM production_job_containers c WHERE c.machine_id = s.machine_id AND c.production_day = d.day),
    CASE WHEN d.day IS NULL THEN NULL ELSE production_label_series(s.series_prefix, d.day,
      (SELECT COALESCE(MAX(c.container_no), 0) + 1 FROM production_job_containers c
        WHERE c.machine_id = s.machine_id AND c.production_day = d.day)) END,
    (SELECT c.series_number FROM production_job_containers c WHERE c.machine_id = s.machine_id
      ORDER BY c.production_day DESC, c.container_no DESC LIMIT 1)
  FROM machine_label_settings s
  CROSS JOIN LATERAL (SELECT production_label_effective_day(s.machine_id) AS day) d
  WHERE s.machine_id = p_machine AND auth.uid() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION production_label_status(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_label_status(UUID) TO authenticated;

-- ─── Ręczna zmiana dnia „+1” - już tylko kierownik/admin (operator nie ma przycisku) ──
CREATE OR REPLACE FUNCTION production_label_next_day(p_machine UUID, p_expected_day INT)
RETURNS machine_label_settings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s machine_label_settings;
BEGIN
  PERFORM production_label_require_role(ARRAY['manager','admin']);
  PERFORM pg_advisory_xact_lock(hashtext('production_job_container:' || p_machine::text));
  SELECT * INTO s FROM machine_label_settings WHERE machine_id = p_machine FOR UPDATE;
  IF NOT FOUND OR NOT s.enabled THEN RAISE EXCEPTION 'Etykiety nie są włączone na tym automacie.'; END IF;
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

-- ─── Nowy pojemnik: dzień przechodzi sam na kolejny po 06:00 ─────────────
-- p_day = dzień, który operator widział na ekranie. Przyjmujemy też dzień sprzed 06:00 (ekran otwarty
-- przez noc) - wtedy pojemnik i tak dostaje nowy dzień, a etykieta drukuje serię zwróconą przez funkcję.
CREATE OR REPLACE FUNCTION production_job_start_container(p_job UUID, p_day INT)
RETURNS production_job_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  j production_jobs;
  s machine_label_settings;
  v_day INT;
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

  SELECT * INTO s FROM machine_label_settings WHERE machine_id = j.machine_id FOR UPDATE;
  IF NOT FOUND OR NOT s.enabled OR s.current_day IS NULL THEN
    RAISE EXCEPTION 'Etykiety nie są włączone na tym automacie (Panel admina → Konfiguracja maszyn).';
  END IF;

  v_day := production_label_effective_day(j.machine_id);
  IF p_day IS DISTINCT FROM v_day AND p_day IS DISTINCT FROM s.current_day THEN
    RAISE EXCEPTION 'Bieżący dzień produkcyjny automatu to % — odśwież ekran i sprawdź serię przed drukiem.', v_day;
  END IF;

  SELECT * INTO v_recent FROM production_job_containers
    WHERE machine_id = j.machine_id AND created_at > production_label_now() - INTERVAL '30 seconds'
    ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Pojemnik % nadano przed chwilą. Jeśli etykieta się nie wydrukowała, użyj „Drukuj ponownie” zamiast nadawać nową serię.',
      v_recent.series_number;
  END IF;

  SELECT COALESCE(MAX(label_no), 0) + 1 INTO v_label FROM production_job_containers WHERE job_id = j.id;
  IF v_label > j.label_count THEN
    RAISE EXCEPTION 'Wykorzystano wszystkie etykiety zlecenia (%). Jeśli potrzeba więcej, kierownik musi skorygować liczbę etykiet.', j.label_count;
  END IF;

  -- Nowy dzień produkcyjny (pierwszy pojemnik po 06:00) - zapisujemy w ustawieniach automatu.
  IF v_day <> s.current_day THEN
    UPDATE machine_label_settings SET current_day = v_day, updated_at = NOW() WHERE machine_id = j.machine_id;
    INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
    VALUES (auth.uid(), 'config_change', 'machine_label_settings', j.machine_id,
      jsonb_build_object('current_day', s.current_day),
      jsonb_build_object('current_day', v_day, 'reason', 'Automatycznie: pierwszy pojemnik dnia produkcyjnego (od 06:00).'));
  END IF;

  SELECT COALESCE(MAX(container_no), 0) + 1 INTO v_container
    FROM production_job_containers WHERE machine_id = j.machine_id AND production_day = v_day;
  v_series := production_label_series(s.series_prefix, v_day, v_container);
  IF EXISTS (SELECT 1 FROM production_job_containers WHERE series_number = v_series) THEN
    RAISE EXCEPTION 'Seria % już istnieje (nadana na innym automacie). Ustaw literę automatu w konfiguracji maszyn.', v_series;
  END IF;

  INSERT INTO production_job_containers
    (job_id, machine_id, label_no, production_day, container_no, series_number, batches, operator_id, shift_id, created_at)
  VALUES (
    j.id, j.machine_id, v_label, v_day, v_container, v_series,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'component_label', c.component_label, 'is_dren', c.is_dren,
        'batch_number', c.batch_number, 'sort_order', c.sort_order) ORDER BY c.sort_order)
      FROM production_job_components c WHERE c.job_id = j.id
    ), '[]'::jsonb),
    auth.uid(), j.shift_id, production_label_now()
  ) RETURNING * INTO r;
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_start_container(UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_start_container(UUID, INT) TO authenticated;

COMMIT;
