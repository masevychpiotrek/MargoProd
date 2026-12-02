-- Numer serii montażowej wg instrukcji 5.3.3: Z-XXXYY
--   Z   - oznaczenie automatu: A = EW/MA/03 (machines.code 'A3'), B = EW/MA/04 (machines.code 'A4'),
--   XXX - kolejny dzień produkcyjny automatu (ciągła numeracja, bez zerowania; po 999 cztery cyfry),
--         ten sam dla zmian I, II i III danego dnia - operator podaje go przy starcie zlecenia,
--   YY  - kolejny pojemnik (zlecenie) w tym dniu produkcyjnym na tym automacie,
--   np. A-00302 = automat EW/MA/03, trzeci dzień produkcyjny, drugi pojemnik.
-- Zlecenia bez numeru dnia (stare rekordy, inne automaty) dostają dotychczasowy numer SER-...

ALTER TABLE production_jobs ADD COLUMN IF NOT EXISTS production_day INT;
ALTER TABLE production_jobs ADD COLUMN IF NOT EXISTS production_container INT;

ALTER TABLE production_jobs DROP CONSTRAINT IF EXISTS production_jobs_production_day_positive;
ALTER TABLE production_jobs ADD CONSTRAINT production_jobs_production_day_positive
  CHECK (production_day IS NULL OR production_day BETWEEN 1 AND 9999);

-- Numer serii montażowej nie może się powtarzać.
CREATE UNIQUE INDEX IF NOT EXISTS idx_production_jobs_assembly_series
  ON production_jobs(machine_id, production_day, production_container)
  WHERE production_day IS NOT NULL;

CREATE OR REPLACE FUNCTION production_job_machine_letter(p_machine_id UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT CASE code WHEN 'A3' THEN 'A' WHEN 'A4' THEN 'B' END FROM machines WHERE id = p_machine_id
$$;

CREATE OR REPLACE FUNCTION production_job_set_numbers()
RETURNS TRIGGER SECURITY DEFINER AS $$
DECLARE
  v_letter TEXT;
  v_last_day INT;
BEGIN
  IF NEW.order_number IS NULL OR NEW.order_number = '' THEN
    NEW.order_number := 'ZP/' || LPAD(nextval('production_job_seq')::text, 6, '0') || '/' || TO_CHAR(NOW(), 'MM/YY');
  END IF;

  IF NEW.production_day IS NOT NULL THEN
    v_letter := production_job_machine_letter(NEW.machine_id);
    IF v_letter IS NULL THEN
      RAISE EXCEPTION 'Automat nie ma oznaczenia literowego serii montażowej (A = EW/MA/03, B = EW/MA/04).';
    END IF;

    -- Blokada tylko tego automatu, żeby dwa równoczesne starty nie dostały tego samego numeru pojemnika.
    PERFORM pg_advisory_xact_lock(hashtext('production_job_series:' || NEW.machine_id::text));

    SELECT MAX(production_day) INTO v_last_day FROM production_jobs WHERE machine_id = NEW.machine_id;
    IF v_last_day IS NOT NULL AND NEW.production_day < v_last_day THEN
      RAISE EXCEPTION 'Numer dnia produkcyjnego % jest mniejszy niż ostatnio użyty na tym automacie (%). Numeracja jest ciągła i nie może się cofać.',
        NEW.production_day, v_last_day;
    END IF;

    SELECT COALESCE(MAX(production_container), 0) + 1 INTO NEW.production_container
      FROM production_jobs WHERE machine_id = NEW.machine_id AND production_day = NEW.production_day;

    NEW.series_number := v_letter || '-' ||
      CASE WHEN NEW.production_day < 1000 THEN LPAD(NEW.production_day::text, 3, '0') ELSE NEW.production_day::text END ||
      CASE WHEN NEW.production_container < 100 THEN LPAD(NEW.production_container::text, 2, '0') ELSE NEW.production_container::text END;
  ELSIF NEW.series_number IS NULL OR NEW.series_number = '' THEN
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

-- Numer dnia i pojemnika (a więc i seria) nie mogą być zmieniane po starcie zlecenia z poziomu klienta.
CREATE OR REPLACE FUNCTION production_job_lock_series()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.production_day IS DISTINCT FROM OLD.production_day
     OR NEW.production_container IS DISTINCT FROM OLD.production_container
     OR (OLD.production_day IS NOT NULL AND NEW.series_number IS DISTINCT FROM OLD.series_number) THEN
    RAISE EXCEPTION 'Numeru serii montażowej nie można zmienić po rozpoczęciu zlecenia.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_production_job_lock_series ON production_jobs;
CREATE TRIGGER trg_production_job_lock_series
  BEFORE UPDATE ON production_jobs
  FOR EACH ROW EXECUTE FUNCTION production_job_lock_series();

-- Podpowiedź dla operatora: ostatnio użyty numer dnia produkcyjnego na automacie.
CREATE OR REPLACE FUNCTION production_job_last_day(p_machine_id UUID)
RETURNS TABLE(production_day INT, series_number TEXT, started_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT j.production_day, j.series_number, j.started_at FROM production_jobs j
  WHERE j.machine_id = p_machine_id AND j.production_day IS NOT NULL
  ORDER BY j.production_day DESC, j.production_container DESC
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION production_job_last_day(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_last_day(UUID) TO authenticated;
