-- Operator może poprawić numer zlecenia (literówkę) tylko przez 30 minut od startu zlecenia.
-- Później zmiana numeru jest zablokowana w bazie: operator ma zatwierdzić zlecenie i rozpocząć nowe,
-- a błędny numer poprawia kierownik korektą z powodem (production_job_correct, migracja 084).
-- Powód: 01.12.2026 numer trwającego od 26.11 zlecenia Z/55/11/26 zmieniono na Z/03/12/26
-- zamiast rozpocząć nowe zlecenie - zlecenie „zniknęło” z listy.

BEGIN;

CREATE OR REPLACE FUNCTION production_job_lock_order_number()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.order_number IS NOT DISTINCT FROM OLD.order_number THEN RETURN NEW; END IF;
  -- SQL Editor / zadania serwisowe (bez zalogowanego użytkownika) oraz kierownik/admin - bez ograniczeń.
  IF auth.uid() IS NULL OR EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text IN ('manager','admin') AND is_active AND deleted_at IS NULL
  ) THEN RETURN NEW; END IF;
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'Nie można zmienić numeru zatwierdzonego zlecenia.';
  END IF;
  IF NOW() - OLD.started_at > INTERVAL '30 minutes' THEN
    RAISE EXCEPTION 'Numer zlecenia % można poprawić tylko w ciągu 30 minut od startu. Jeśli to nowe zlecenie — zatwierdź bieżące i rozpocznij nowe. Błędny numer poprawi kierownik (korekta zlecenia).',
      OLD.order_number;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_production_job_lock_order_number ON production_jobs;
CREATE TRIGGER trg_production_job_lock_order_number
  BEFORE UPDATE OF order_number ON production_jobs
  FOR EACH ROW EXECUTE FUNCTION production_job_lock_order_number();

COMMIT;
