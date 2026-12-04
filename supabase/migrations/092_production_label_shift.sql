-- Pojemnik należy do zmiany, na której POWSTAŁ (dotąd: do zmiany, na której rozpoczęto zlecenie - przy zleceniu
-- trwającym kilka zmian etykieta miała złą ZMIANĘ). Poprawka istniejących pojemników według godziny nadania.
-- Ponowny wydruk etykiety: operator tylko dla pojemników ze swojej (bieżącej) zmiany, starsze - kierownik/admin.
-- Wymaga migracji 091.

BEGIN;

UPDATE production_job_containers c SET shift_id = s.id
  FROM shifts s
 WHERE s.machine_id = c.machine_id AND s.started_at <= c.created_at
   AND (s.ended_at IS NULL OR s.ended_at > c.created_at)
   AND c.shift_id IS DISTINCT FROM s.id;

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
  v_shift UUID;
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

  -- Zmiana, na której pojemnik faktycznie powstaje (zlecenie może trwać przez kilka zmian).
  SELECT id INTO v_shift FROM shifts WHERE machine_id = j.machine_id AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1;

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
    auth.uid(), COALESCE(v_shift, j.shift_id), production_label_now()
  ) RETURNING * INTO r;
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_start_container(UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_start_container(UUID, INT) TO authenticated;

-- ─── Ponowny wydruk (KOPIA): operator tylko ze swojej zmiany ──────────────
CREATE OR REPLACE FUNCTION production_job_container_reprinted(p_container UUID)
RETURNS production_job_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c production_job_containers;
  s shifts;
  r production_job_containers;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  SELECT * INTO c FROM production_job_containers WHERE id = p_container FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nie znaleziono pojemnika.'; END IF;

  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text IN ('manager','admin') AND is_active AND deleted_at IS NULL) THEN
    SELECT * INTO s FROM shifts WHERE machine_id = c.machine_id AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1;
    IF s.id IS NULL OR c.created_at < s.started_at THEN
      RAISE EXCEPTION 'Etykietę % nadano na innej zmianie — ponownie wydrukować ją może tylko kierownik.', c.series_number;
    END IF;
  END IF;

  UPDATE production_job_containers SET reprint_count = reprint_count + 1, last_reprinted_at = NOW()
    WHERE id = p_container RETURNING * INTO r;
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_container_reprinted(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_container_reprinted(UUID) TO authenticated;

COMMIT;
