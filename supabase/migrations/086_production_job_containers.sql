-- Seria montażowa nadawana POJEMNIKOWI, nie zleceniu (instrukcja 5.3.3).
-- Pojemnik = jedna etykieta zlecenia (700 szt. dla 150 cm, 650 szt. dla 180 cm), więc zlecenie na N etykiet
-- to N pojemników z własnymi seriami Z-XXXYY, nadawanymi przez operatora przy starcie napełniania:
--   Z   - automat: A = EW/MA/03 (machines.code 'A3'), B = EW/MA/04 ('A4'),
--   XXX - kolejny dzień produkcyjny automatu (ciągły, bez zerowania; po 999 cztery cyfry),
--   YY  - kolejny pojemnik w tym dniu na tym automacie (po 99 trzy cyfry).
--
-- Migracja 085 nadawała serię całemu zleceniu - to wycofujemy (zlecenie wraca do numeru SER-...).

BEGIN;

-- ─── Wycofanie serii na poziomie zlecenia (085) ───────────────────────────
DROP TRIGGER IF EXISTS trg_production_job_lock_series ON production_jobs;
DROP FUNCTION IF EXISTS production_job_lock_series();
DROP FUNCTION IF EXISTS production_job_last_day(UUID);
DROP INDEX IF EXISTS idx_production_jobs_assembly_series;
ALTER TABLE production_jobs DROP CONSTRAINT IF EXISTS production_jobs_production_day_positive;
ALTER TABLE production_jobs DROP COLUMN IF EXISTS production_container;
ALTER TABLE production_jobs DROP COLUMN IF EXISTS production_day;

CREATE OR REPLACE FUNCTION production_job_set_numbers()
RETURNS TRIGGER SECURITY DEFINER AS $$
BEGIN
  IF NEW.order_number IS NULL OR NEW.order_number = '' THEN
    NEW.order_number := 'ZP/' || LPAD(nextval('production_job_seq')::text, 6, '0') || '/' || TO_CHAR(NOW(), 'MM/YY');
  END IF;
  IF NEW.series_number IS NULL OR NEW.series_number = '' THEN
    NEW.series_number := 'SER-' || COALESCE((SELECT code FROM machines WHERE id = NEW.machine_id), 'X') || '-' ||
      TO_CHAR(NOW(), 'YYYYMMDD') || '-' ||
      LPAD((
        SELECT COUNT(*) + 1 FROM production_jobs
        WHERE machine_id = NEW.machine_id AND started_at::date = CURRENT_DATE
      )::text, 2, '0');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION production_job_machine_letter(p_machine_id UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE code WHEN 'A3' THEN 'A' WHEN 'A4' THEN 'B' END FROM machines WHERE id = p_machine_id
$$;

-- ─── Pojemniki ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS production_job_containers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          UUID NOT NULL REFERENCES production_jobs(id) ON DELETE CASCADE,
  machine_id      UUID NOT NULL REFERENCES machines(id),
  label_no        INT NOT NULL CHECK (label_no >= 1),          -- numer etykiety w zleceniu (1..label_count)
  production_day  INT NOT NULL CHECK (production_day BETWEEN 1 AND 9999),
  container_no    INT NOT NULL CHECK (container_no >= 1),      -- YY
  series_number   TEXT NOT NULL,
  -- Serie półfabrykatów w chwili startu pojemnika (do kodu QR, także przy ponownym wydruku).
  batches         JSONB NOT NULL DEFAULT '[]'::jsonb,
  operator_id     UUID REFERENCES profiles(id),
  shift_id        UUID REFERENCES shifts(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id, label_no),
  UNIQUE (machine_id, production_day, container_no)
);
CREATE INDEX IF NOT EXISTS idx_production_job_containers_job ON production_job_containers(job_id);
CREATE INDEX IF NOT EXISTS idx_production_job_containers_machine_day ON production_job_containers(machine_id, production_day DESC);

ALTER TABLE production_job_containers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "production_job_containers_read" ON production_job_containers;
CREATE POLICY "production_job_containers_read" ON production_job_containers FOR SELECT
  USING (auth.uid() IS NOT NULL);
-- Brak polityk INSERT/UPDATE/DELETE: pojemnik powstaje wyłącznie przez production_job_start_container().
GRANT SELECT ON production_job_containers TO authenticated;

CREATE OR REPLACE FUNCTION production_job_start_container(p_job UUID, p_day INT)
RETURNS production_job_containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  j production_jobs;
  v_letter TEXT;
  v_last_day INT;
  v_label INT;
  v_container INT;
  r production_job_containers;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active
      AND deleted_at IS NULL AND role::text IN ('operator','manager','admin')
  ) THEN RAISE EXCEPTION 'Brak dostępu.'; END IF;

  SELECT * INTO j FROM production_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.status <> 'active' THEN RAISE EXCEPTION 'Zlecenie nie jest aktywne. Odśwież ekran.'; END IF;

  v_letter := production_job_machine_letter(j.machine_id);
  IF v_letter IS NULL THEN
    RAISE EXCEPTION 'Automat nie ma oznaczenia literowego serii montażowej (A = EW/MA/03, B = EW/MA/04).';
  END IF;
  IF p_day IS NULL OR p_day < 1 OR p_day > 9999 THEN
    RAISE EXCEPTION 'Podaj numer dnia produkcyjnego automatu (1–9999).';
  END IF;

  -- Jeden automat naraz - dwa równoczesne kliknięcia nie dostaną tego samego numeru pojemnika.
  PERFORM pg_advisory_xact_lock(hashtext('production_job_container:' || j.machine_id::text));

  SELECT MAX(production_day) INTO v_last_day FROM production_job_containers WHERE machine_id = j.machine_id;
  IF v_last_day IS NOT NULL AND p_day < v_last_day THEN
    RAISE EXCEPTION 'Numer dnia produkcyjnego % jest mniejszy niż ostatnio użyty na tym automacie (%). Numeracja jest ciągła i nie może się cofać.',
      p_day, v_last_day;
  END IF;

  SELECT COALESCE(MAX(label_no), 0) + 1 INTO v_label FROM production_job_containers WHERE job_id = j.id;
  IF v_label > j.label_count THEN
    RAISE EXCEPTION 'Wykorzystano wszystkie etykiety zlecenia (%). Jeśli potrzeba więcej, kierownik musi skorygować liczbę etykiet.', j.label_count;
  END IF;

  SELECT COALESCE(MAX(container_no), 0) + 1 INTO v_container
    FROM production_job_containers WHERE machine_id = j.machine_id AND production_day = p_day;

  INSERT INTO production_job_containers
    (job_id, machine_id, label_no, production_day, container_no, series_number, batches, operator_id, shift_id)
  VALUES (
    j.id, j.machine_id, v_label, p_day, v_container,
    v_letter || '-' ||
      CASE WHEN p_day < 1000 THEN LPAD(p_day::text, 3, '0') ELSE p_day::text END ||
      CASE WHEN v_container < 100 THEN LPAD(v_container::text, 2, '0') ELSE v_container::text END,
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

-- Podpowiedź dla operatora: ostatnio użyty dzień produkcyjny i seria na automacie.
CREATE OR REPLACE FUNCTION production_container_last(p_machine_id UUID)
RETURNS TABLE(production_day INT, series_number TEXT, created_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.production_day, c.series_number, c.created_at FROM production_job_containers c
  WHERE c.machine_id = p_machine_id
  ORDER BY c.production_day DESC, c.container_no DESC
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION production_container_last(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_container_last(UUID) TO authenticated;

COMMIT;
