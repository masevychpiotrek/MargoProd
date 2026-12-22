-- Komora IS PRO - półprodukt montowany na automacie NA MAGAZYN (bez zlecenia produkcyjnego).
-- Wymaga migracji 088 i 091. Migracja WYŁĄCZNIE dodaje obiekty chamber_*; produkcja IS PRO działa bez zmian,
-- a sztuki komór nie wchodzą do raportów zestawów (osobne tabele, bez shifts / hourly_reports).
--
-- Automat napełnia jednocześnie dwa pojemniki: LEWA i PRAWA. Każdy ma własną etykietę i serię [Z-]XXXYY jak na
-- IS PRO, ale z OSOBNYM licznikiem (dzień 041 + pojemnik 01 = 04101). Dzień zmienia się sam o 06:00 przy
-- pierwszym pojemniku. Serie 7 składników są pamiętane na automacie: nowy pojemnik dostaje komplet bieżących
-- serii, a wymiana składnika dopisuje nową serię do pojemników, które są w tej chwili otwarte.
--
-- Domyślnie WYŁĄCZONE: kierownik/admin włącza na konkretnym automacie (Komora na magazyn → Ustawienia).

BEGIN;

-- ─── Tabele ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chamber_machine_settings (
  machine_id            UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  enabled               BOOLEAN NOT NULL DEFAULT false,
  series_prefix         TEXT CHECK (series_prefix IS NULL OR series_prefix ~ '^[A-Z]$'),
  current_day           INT CHECK (current_day IS NULL OR current_day BETWEEN 1 AND 9999),
  pieces_per_container  INT CHECK (pieces_per_container IS NULL OR pieces_per_container > 0),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by            UUID REFERENCES profiles(id),
  CHECK (NOT enabled OR current_day IS NOT NULL)
);

-- Praca operatora przy komorach (odpowiednik zmiany).
CREATE TABLE IF NOT EXISTS chamber_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id   UUID NOT NULL REFERENCES machines(id),
  operator_id  UUID NOT NULL REFERENCES profiles(id),
  shift_type   TEXT NOT NULL CHECK (shift_type IN ('I','II','III')),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chamber_runs_open ON chamber_runs(machine_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_chamber_runs_operator ON chamber_runs(operator_id, started_at DESC);

-- Serie składników założone teraz na automacie (przechodzą na następną zmianę).
CREATE TABLE IF NOT EXISTS chamber_machine_components (
  machine_id     UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  component_key  TEXT NOT NULL,
  batch_number   TEXT NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     UUID REFERENCES profiles(id),
  PRIMARY KEY (machine_id, component_key)
);

CREATE TABLE IF NOT EXISTS chamber_containers (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id         UUID NOT NULL REFERENCES machines(id),
  run_id             UUID REFERENCES chamber_runs(id),
  side               TEXT NOT NULL CHECK (side IN ('LEWA','PRAWA')),
  production_day     INT NOT NULL CHECK (production_day BETWEEN 1 AND 9999),
  container_no       INT NOT NULL CHECK (container_no >= 1),
  series_number      TEXT NOT NULL UNIQUE,
  shift_type         TEXT NOT NULL CHECK (shift_type IN ('I','II','III')),
  operator_id        UUID REFERENCES profiles(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at          TIMESTAMPTZ,
  closed_by          UUID REFERENCES profiles(id),
  quantity           INT CHECK (quantity IS NULL OR quantity > 0),
  reprint_count      INT NOT NULL DEFAULT 0,
  last_reprinted_at  TIMESTAMPTZ,
  UNIQUE (machine_id, production_day, container_no),
  CHECK ((closed_at IS NULL) = (quantity IS NULL))
);
-- Po każdej stronie automatu może być otwarty najwyżej jeden pojemnik (chroni też przed podwójnym kliknięciem).
CREATE UNIQUE INDEX IF NOT EXISTS idx_chamber_containers_open ON chamber_containers(machine_id, side) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_chamber_containers_created ON chamber_containers(created_at DESC);

-- Co było w pojemniku: serie ze startu (from_start) i dołożone przy wymianie w trakcie napełniania.
CREATE TABLE IF NOT EXISTS chamber_container_batches (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  container_id   UUID NOT NULL REFERENCES chamber_containers(id) ON DELETE CASCADE,
  component_key  TEXT NOT NULL,
  batch_number   TEXT NOT NULL,
  from_start     BOOLEAN NOT NULL,
  added_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  added_by       UUID REFERENCES profiles(id),
  UNIQUE (container_id, component_key, batch_number)
);
CREATE INDEX IF NOT EXISTS idx_chamber_container_batches_batch ON chamber_container_batches(batch_number);

-- Odczyt dla zalogowanych; brak polityk zapisu - zmiany wyłącznie przez funkcje poniżej.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['chamber_machine_settings','chamber_runs','chamber_machine_components','chamber_containers','chamber_container_batches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (auth.uid() IS NOT NULL)', t || '_read', t);
    EXECUTE format('GRANT SELECT ON %I TO authenticated', t);
  END LOOP;
END $$;

-- ─── Pomocnicze ───────────────────────────────────────────────────────────
-- Zgodne 1:1 z CHAMBER_COMPONENTS w src/lib/chamberProduction.ts.
CREATE OR REPLACE FUNCTION chamber_component_keys() RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['komora','igla','zatyczka','filtr_plynu','filtr_powietrza','oslonka_igly','mieszanina']
$$;

CREATE OR REPLACE FUNCTION chamber_shift_at(p_at TIMESTAMPTZ) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN h >= 6 AND h < 14 THEN 'I' WHEN h >= 14 AND h < 22 THEN 'II' ELSE 'III' END
  FROM (SELECT EXTRACT(HOUR FROM p_at AT TIME ZONE 'Europe/Warsaw') AS h) x
$$;

-- Numer dnia, który dostanie NASTĘPNY pojemnik (zasada jak w migracji 091, osobny licznik).
CREATE OR REPLACE FUNCTION chamber_effective_day(p_machine UUID) RETURNS INT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN s.current_day < 9999
      AND production_label_window(last.created_at) < production_label_window(production_label_now())
    THEN s.current_day + 1 ELSE s.current_day END
  FROM chamber_machine_settings s
  LEFT JOIN LATERAL (
    SELECT MAX(c.created_at) AS created_at FROM chamber_containers c
     WHERE c.machine_id = s.machine_id AND c.production_day = s.current_day
  ) last ON true
  WHERE s.machine_id = p_machine
$$;
REVOKE ALL ON FUNCTION chamber_effective_day(UUID) FROM PUBLIC;

-- Wspólna kontrola funkcji operatora: uprawnienia, blokada automatu, włączenie i otwarta praca przy komorach.
CREATE OR REPLACE FUNCTION chamber_require_run(p_machine UUID) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_run UUID;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  PERFORM pg_advisory_xact_lock(hashtext('chamber:' || p_machine::text));
  IF NOT EXISTS (SELECT 1 FROM chamber_machine_settings WHERE machine_id = p_machine AND enabled) THEN
    RAISE EXCEPTION 'Produkcja komory nie jest włączona na tym automacie.';
  END IF;
  SELECT id INTO v_run FROM chamber_runs WHERE machine_id = p_machine AND ended_at IS NULL;
  IF v_run IS NULL THEN RAISE EXCEPTION 'Praca przy komorach jest zakończona. Rozpocznij ją ponownie w „Moja zmiana”.'; END IF;
  RETURN v_run;
END;
$$;
REVOKE ALL ON FUNCTION chamber_require_run(UUID) FROM PUBLIC;

-- ─── Ustawienia automatu (kierownik / admin) ──────────────────────────────
CREATE OR REPLACE FUNCTION chamber_settings_set(p_machine UUID, p_enabled BOOLEAN, p_prefix TEXT, p_day INT, p_pieces INT)
RETURNS chamber_machine_settings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_prefix TEXT := NULLIF(UPPER(TRIM(COALESCE(p_prefix, ''))), '');
  v_last INT;
  old_row chamber_machine_settings;
  r chamber_machine_settings;
BEGIN
  PERFORM production_label_require_role(ARRAY['admin','manager']);
  IF NOT EXISTS (SELECT 1 FROM machines WHERE id = p_machine) THEN RAISE EXCEPTION 'Nieznany automat.'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'Podaj, czy produkcja komory ma być włączona.'; END IF;
  IF v_prefix IS NOT NULL AND v_prefix !~ '^[A-Z]$' THEN RAISE EXCEPTION 'Litera automatu to jedna litera A–Z albo puste pole.'; END IF;
  IF p_day IS NOT NULL AND p_day NOT BETWEEN 1 AND 9999 THEN RAISE EXCEPTION 'Dzień produkcyjny musi być w zakresie 1–9999.'; END IF;
  IF p_enabled AND p_day IS NULL THEN RAISE EXCEPTION 'Przed włączeniem podaj początkowy dzień produkcyjny komór (XXX).'; END IF;
  IF p_pieces IS NOT NULL AND p_pieces < 1 THEN RAISE EXCEPTION 'Liczba sztuk w pojemniku musi być większa od zera.'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('chamber:' || p_machine::text));
  SELECT MAX(production_day) INTO v_last FROM chamber_containers WHERE machine_id = p_machine;
  IF v_last IS NOT NULL AND (p_day IS NULL OR p_day < v_last) THEN
    RAISE EXCEPTION 'Dzień nie może być mniejszy niż ostatnio użyty dla komór na tym automacie (%).', v_last;
  END IF;

  SELECT * INTO old_row FROM chamber_machine_settings WHERE machine_id = p_machine FOR UPDATE;
  INSERT INTO chamber_machine_settings (machine_id, enabled, series_prefix, current_day, pieces_per_container, updated_at, updated_by)
  VALUES (p_machine, p_enabled, v_prefix, p_day, p_pieces, NOW(), auth.uid())
  ON CONFLICT (machine_id) DO UPDATE SET enabled = EXCLUDED.enabled, series_prefix = EXCLUDED.series_prefix,
    current_day = EXCLUDED.current_day, pieces_per_container = EXCLUDED.pieces_per_container,
    updated_at = NOW(), updated_by = auth.uid()
  RETURNING * INTO r;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'chamber_machine_settings', p_machine,
    CASE WHEN old_row.machine_id IS NULL THEN NULL ELSE to_jsonb(old_row) END, to_jsonb(r));
  RETURN r;
END;
$$;

-- ─── Start / koniec pracy ─────────────────────────────────────────────────
-- Otwarte pojemniki i założone serie zostają na automacie: następny operator napełnia je dalej.
CREATE OR REPLACE FUNCTION chamber_run_start(p_machine UUID, p_shift TEXT)
RETURNS chamber_runs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r chamber_runs;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  IF p_shift IS NULL OR p_shift NOT IN ('I','II','III') THEN RAISE EXCEPTION 'Wybierz zmianę.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('chamber:' || p_machine::text));
  IF NOT EXISTS (SELECT 1 FROM chamber_machine_settings WHERE machine_id = p_machine AND enabled) THEN
    RAISE EXCEPTION 'Produkcja komory nie jest włączona na tym automacie.';
  END IF;
  -- Zmiana trwa 8 h + 60 min na raporty; starsza niezamknięta to zapomniany rekord i nie blokuje.
  IF EXISTS (SELECT 1 FROM shifts WHERE machine_id = p_machine AND ended_at IS NULL
             AND started_at > production_label_now() - INTERVAL '10 hours') THEN
    RAISE EXCEPTION 'Na tym automacie trwa zmiana IS PRO. Najpierw ją zakończ.';
  END IF;
  -- Przejęcie automatu: poprzednia praca (także zapomniana) jest zamykana.
  UPDATE chamber_runs SET ended_at = production_label_now()
    WHERE ended_at IS NULL AND (machine_id = p_machine OR operator_id = auth.uid());
  INSERT INTO chamber_runs (machine_id, operator_id, shift_type, started_at)
  VALUES (p_machine, auth.uid(), p_shift, production_label_now()) RETURNING * INTO r;
  RETURN r;
END;
$$;

CREATE OR REPLACE FUNCTION chamber_run_end(p_run UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  UPDATE chamber_runs SET ended_at = production_label_now() WHERE id = p_run AND ended_at IS NULL
    AND (operator_id = auth.uid() OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('manager','admin')));
  IF NOT FOUND THEN RAISE EXCEPTION 'Ta praca jest już zakończona albo należy do innego operatora.'; END IF;
END;
$$;

-- Dzień i dwie następne serie (podgląd dla operatora).
CREATE OR REPLACE FUNCTION chamber_status(p_machine UUID)
RETURNS TABLE(production_day INT, pieces_per_container INT, next_series TEXT[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.day, s.pieces_per_container,
    ARRAY[production_label_series(s.series_prefix, d.day, n.used + 1), production_label_series(s.series_prefix, d.day, n.used + 2)]
  FROM chamber_machine_settings s
  CROSS JOIN LATERAL (SELECT chamber_effective_day(s.machine_id) AS day) d
  CROSS JOIN LATERAL (SELECT COALESCE(MAX(c.container_no), 0) AS used FROM chamber_containers c
    WHERE c.machine_id = s.machine_id AND c.production_day = d.day) n
  WHERE s.machine_id = p_machine AND s.enabled AND auth.uid() IS NOT NULL
$$;

-- ─── Składnik: pierwszy wpis, wymiana albo poprawa pomyłki ────────────────
-- Wymiana: otwarte pojemniki mają starą I nową serię. Poprawa (p_correction): zła seria jest w nich zastępowana.
CREATE OR REPLACE FUNCTION chamber_component_set(p_machine UUID, p_key TEXT, p_batch TEXT, p_correction BOOLEAN DEFAULT false)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_batch TEXT := TRIM(COALESCE(p_batch, ''));
  v_old TEXT;
  v_open INT;
BEGIN
  PERFORM chamber_require_run(p_machine);
  IF p_key IS NULL OR NOT p_key = ANY (chamber_component_keys()) THEN RAISE EXCEPTION 'Nieznany składnik.'; END IF;
  IF LENGTH(v_batch) NOT BETWEEN 3 AND 64 OR v_batch ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'To nie jest poprawny numer serii.'; END IF;

  SELECT batch_number INTO v_old FROM chamber_machine_components WHERE machine_id = p_machine AND component_key = p_key;
  SELECT COUNT(*) INTO v_open FROM chamber_containers WHERE machine_id = p_machine AND closed_at IS NULL;
  IF v_old = v_batch THEN RETURN v_open; END IF;

  INSERT INTO chamber_machine_components (machine_id, component_key, batch_number, updated_at, updated_by)
  VALUES (p_machine, p_key, v_batch, production_label_now(), auth.uid())
  ON CONFLICT (machine_id, component_key) DO UPDATE
    SET batch_number = EXCLUDED.batch_number, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by;

  INSERT INTO chamber_container_batches (container_id, component_key, batch_number, from_start, added_at, added_by)
  SELECT c.id, p_key, v_batch,
    COALESCE(p_correction AND (SELECT b.from_start FROM chamber_container_batches b
      WHERE b.container_id = c.id AND b.component_key = p_key AND b.batch_number = v_old), false),
    production_label_now(), auth.uid()
  FROM chamber_containers c WHERE c.machine_id = p_machine AND c.closed_at IS NULL
  ON CONFLICT (container_id, component_key, batch_number) DO NOTHING;

  IF p_correction AND v_old IS NOT NULL THEN
    DELETE FROM chamber_container_batches b USING chamber_containers c
      WHERE c.id = b.container_id AND c.machine_id = p_machine AND c.closed_at IS NULL
        AND b.component_key = p_key AND b.batch_number = v_old;
  END IF;

  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'chamber_machine_components', p_machine,
    jsonb_build_object('component', p_key, 'batch_number', v_old),
    jsonb_build_object('component', p_key, 'batch_number', v_batch, 'correction', COALESCE(p_correction, false), 'open_containers', v_open));
  RETURN v_open;
END;
$$;

-- ─── Nowe pojemniki: para LEWA + PRAWA albo tylko wolna strona ────────────
CREATE OR REPLACE FUNCTION chamber_containers_start(p_machine UUID, p_sides TEXT[])
RETURNS SETOF chamber_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_run UUID;
  s chamber_machine_settings;
  v_day INT;
  v_no INT;
  v_side TEXT;
  v_series TEXT;
  r chamber_containers;
BEGIN
  v_run := chamber_require_run(p_machine);
  IF p_sides IS NULL OR cardinality(p_sides) = 0 OR NOT p_sides <@ ARRAY['LEWA','PRAWA'] THEN
    RAISE EXCEPTION 'Wybierz stronę: LEWA albo PRAWA.';
  END IF;
  IF EXISTS (SELECT 1 FROM chamber_containers c WHERE c.machine_id = p_machine AND c.closed_at IS NULL AND c.side = ANY (p_sides)) THEN
    RAISE EXCEPTION 'Po tej stronie jest już otwarty pojemnik. Odśwież ekran albo najpierw go zamknij.';
  END IF;
  IF (SELECT COUNT(*) FROM chamber_machine_components m WHERE m.machine_id = p_machine AND m.component_key = ANY (chamber_component_keys()))
     < cardinality(chamber_component_keys()) THEN
    RAISE EXCEPTION 'Najpierw wpisz serie wszystkich składników.';
  END IF;

  SELECT * INTO s FROM chamber_machine_settings WHERE machine_id = p_machine FOR UPDATE;
  v_day := chamber_effective_day(p_machine);
  IF v_day <> s.current_day THEN
    UPDATE chamber_machine_settings SET current_day = v_day, updated_at = NOW() WHERE machine_id = p_machine;
  END IF;
  SELECT COALESCE(MAX(c.container_no), 0) INTO v_no FROM chamber_containers c WHERE c.machine_id = p_machine AND c.production_day = v_day;

  -- LEWA zawsze pierwsza, więc w parze ma niższy numer.
  FOREACH v_side IN ARRAY ARRAY['LEWA','PRAWA'] LOOP
    CONTINUE WHEN NOT v_side = ANY (p_sides);
    v_no := v_no + 1;
    v_series := production_label_series(s.series_prefix, v_day, v_no);
    IF EXISTS (SELECT 1 FROM chamber_containers c WHERE c.series_number = v_series) THEN
      RAISE EXCEPTION 'Seria komory % już istnieje (nadana na innym automacie). Kierownik musi ustawić literę automatu.', v_series;
    END IF;
    INSERT INTO chamber_containers (machine_id, run_id, side, production_day, container_no, series_number, shift_type, operator_id, created_at)
    VALUES (p_machine, v_run, v_side, v_day, v_no, v_series, chamber_shift_at(production_label_now()), auth.uid(), production_label_now())
    RETURNING * INTO r;
    INSERT INTO chamber_container_batches (container_id, component_key, batch_number, from_start, added_at, added_by)
    SELECT r.id, m.component_key, m.batch_number, true, r.created_at, auth.uid()
      FROM chamber_machine_components m WHERE m.machine_id = p_machine AND m.component_key = ANY (chamber_component_keys());
    RETURN NEXT r;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION chamber_container_close(p_container UUID, p_quantity INT) RETURNS chamber_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r chamber_containers; v_machine UUID;
BEGIN
  SELECT machine_id INTO v_machine FROM chamber_containers WHERE id = p_container;
  IF v_machine IS NULL THEN RAISE EXCEPTION 'Nieznany pojemnik.'; END IF;
  PERFORM chamber_require_run(v_machine);
  IF p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Podaj liczbę sztuk w pojemniku.'; END IF;
  UPDATE chamber_containers SET closed_at = production_label_now(), closed_by = auth.uid(), quantity = p_quantity
    WHERE id = p_container AND closed_at IS NULL RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ten pojemnik jest już zamknięty. Odśwież ekran.'; END IF;
  RETURN r;
END;
$$;

CREATE OR REPLACE FUNCTION chamber_container_reprinted(p_container UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_series TEXT;
BEGIN
  PERFORM production_label_require_role(ARRAY['operator','manager','admin']);
  UPDATE chamber_containers SET reprint_count = reprint_count + 1, last_reprinted_at = NOW()
    WHERE id = p_container RETURNING series_number INTO v_series;
  IF v_series IS NULL THEN RAISE EXCEPTION 'Nieznany pojemnik.'; END IF;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, new_values)
  VALUES (auth.uid(), 'config_change', 'chamber_containers', p_container, jsonb_build_object('event', 'label_reprint', 'series_number', v_series));
END;
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'chamber_settings_set(UUID, BOOLEAN, TEXT, INT, INT)', 'chamber_run_start(UUID, TEXT)', 'chamber_run_end(UUID)',
    'chamber_status(UUID)', 'chamber_component_set(UUID, TEXT, TEXT, BOOLEAN)', 'chamber_containers_start(UUID, TEXT[])',
    'chamber_container_close(UUID, INT)', 'chamber_container_reprinted(UUID)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO authenticated';
  END LOOP;
END $$;

COMMIT;
