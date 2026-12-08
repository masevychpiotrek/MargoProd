-- Zakresy serii wyrobu (pojemników) w zleceniu, np. „41101-41122, 41201-41288”.
-- Kolejne pojemniki tego samego dnia produkcyjnego łączone są w jeden zakres; przerwa w numeracji
-- (np. pojemniki innego zlecenia w środku dnia) albo nowy dzień zaczyna nowy zakres.
-- Funkcja czyta pojemniki z uprawnieniami wywołującego (RLS jak dla tabeli). Wymaga migracji 086.

BEGIN;

CREATE OR REPLACE FUNCTION production_job_series_ranges(p_jobs UUID[])
RETURNS TABLE (job_id UUID, ranges TEXT, containers INT, first_at TIMESTAMPTZ, last_at TIMESTAMPTZ)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH c AS (
    SELECT c.job_id, c.production_day, c.container_no, c.series_number, c.created_at,
           c.container_no - ROW_NUMBER() OVER (PARTITION BY c.job_id, c.machine_id, c.production_day ORDER BY c.container_no) AS grp
      FROM production_job_containers c
     WHERE c.job_id = ANY (p_jobs)
  ), r AS (
    SELECT c.job_id, c.production_day, c.grp, MIN(c.container_no) AS first_no, COUNT(*) AS n,
           (ARRAY_AGG(c.series_number ORDER BY c.container_no))[1] AS first_series,
           (ARRAY_AGG(c.series_number ORDER BY c.container_no DESC))[1] AS last_series,
           MIN(c.created_at) AS first_at, MAX(c.created_at) AS last_at
      FROM c GROUP BY c.job_id, c.production_day, c.grp
  )
  SELECT r.job_id,
         STRING_AGG(CASE WHEN r.n = 1 THEN r.first_series ELSE r.first_series || '-' || r.last_series END, ', '
                    ORDER BY r.production_day, r.first_no),
         SUM(r.n)::INT, MIN(r.first_at), MAX(r.last_at)
    FROM r GROUP BY r.job_id
$$;
REVOKE ALL ON FUNCTION production_job_series_ranges(UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_series_ranges(UUID[]) TO authenticated;

COMMIT;
