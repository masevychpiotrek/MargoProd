-- Historia ponownych wydruków etykiet: każdy ponowny wydruk zapisuje w audit_logs KTO i KIEDY drukował
-- (dotąd tylko licznik reprint_count). Kierownik widzi tę historię w panelu zleceń produkcyjnych.
-- Zasady bez zmian (092): operator - etykiety ze swojej (bieżącej) zmiany, kierownik/admin - każde.
-- Wymaga migracji 092.

BEGIN;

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

  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'production_job_containers', c.id,
    jsonb_build_object('reprint_count', c.reprint_count),
    jsonb_build_object('event', 'label_reprint', 'reprint_count', r.reprint_count, 'series_number', c.series_number,
      'label_no', c.label_no, 'job_id', c.job_id, 'reason', 'Ponowny wydruk etykiety ' || c.series_number || ' (KOPIA).'));
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION production_job_container_reprinted(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_container_reprinted(UUID) TO authenticated;

COMMIT;
