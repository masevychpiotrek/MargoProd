-- Kolejka zleceń na automat: kierownik planuje z góry kolejne zlecenia (numer, asortyment, liczba etykiet),
-- zmienia ich kolejność, usuwa albo uruchamia od razu (z przezbrojeniem). Gdy operator zatwierdzi bieżące zlecenie,
-- jednym przyciskiem rozpoczyna PIERWSZE z kolejki swojego automatu (nie startuje samo - zatwierdzone przez pomyłkę
-- zlecenie da się wtedy dalej przywrócić do edycji). Zlecenie z kolejki powstaje tą samą funkcją
-- production_job_create (090), więc numer, asortyment i przelicznik są sprawdzane tak samo.
-- Wymaga migracji 090.

BEGIN;

CREATE TABLE IF NOT EXISTS production_job_queue (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id       UUID NOT NULL REFERENCES machines(id),
  order_number     TEXT NOT NULL UNIQUE,
  assortment_name  TEXT NOT NULL,
  label_count      INT NOT NULL CHECK (label_count > 0),
  position         INT NOT NULL,
  created_by       UUID REFERENCES profiles(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_production_job_queue_machine ON production_job_queue(machine_id, position);

ALTER TABLE production_job_queue ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "production_job_queue_read" ON production_job_queue;
CREATE POLICY "production_job_queue_read" ON production_job_queue FOR SELECT USING (auth.uid() IS NOT NULL);
-- Zmiany tylko przez funkcje poniżej.
REVOKE ALL ON production_job_queue FROM PUBLIC, authenticated;
GRANT SELECT ON production_job_queue TO authenticated;

CREATE OR REPLACE FUNCTION production_job_queue_is_manager()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text IN ('manager','admin') AND is_active AND deleted_at IS NULL)
$$;
REVOKE ALL ON FUNCTION production_job_queue_is_manager() FROM PUBLIC;

-- ─── Blokada operatora (090) - przepuszcza start zlecenia z kolejki ──────
CREATE OR REPLACE FUNCTION production_job_manager_only_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_machine machines;
BEGIN
  -- SQL Editor / funkcje serwisowe, kierownik/admin oraz start zlecenia z kolejki - bez ograniczeń.
  IF auth.uid() IS NULL OR COALESCE(current_setting('margoline.queue_start', true), '') = 'on' OR EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text IN ('manager','admin') AND is_active AND deleted_at IS NULL
  ) THEN RETURN NEW; END IF;

  SELECT * INTO v_machine FROM machines WHERE id = NEW.machine_id;
  IF NOT FOUND OR NOT v_machine.jobs_by_manager THEN
    IF TG_OP = 'UPDATE' AND NEW.machine_id IS DISTINCT FROM OLD.machine_id
       AND EXISTS (SELECT 1 FROM machines WHERE id = OLD.machine_id AND jobs_by_manager) THEN
      RAISE EXCEPTION 'Zlecenia tego automatu prowadzi kierownik.';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Na automacie % zlecenia zakłada kierownik. Poczekaj, aż kierownik doda zlecenie.', v_machine.name;
  END IF;
  IF NEW.order_number IS DISTINCT FROM OLD.order_number
     OR NEW.assortment_name IS DISTINCT FROM OLD.assortment_name
     OR NEW.label_count IS DISTINCT FROM OLD.label_count
     OR NEW.calculated_qty IS DISTINCT FROM OLD.calculated_qty
     OR NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
    RAISE EXCEPTION 'Na automacie % numer, asortyment i liczbę etykiet zlecenia zmienia tylko kierownik.', v_machine.name;
  END IF;
  RETURN NEW;
END;
$$;

-- ─── production_job_create (090) - także dla startu z kolejki ────────────
CREATE OR REPLACE FUNCTION production_job_create(
  p_machine UUID, p_order TEXT, p_assortment TEXT, p_labels INT, p_close_previous BOOLEAN DEFAULT false
) RETURNS production_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order TEXT := UPPER(TRIM(COALESCE(p_order, '')));
  v_from_queue BOOLEAN := COALESCE(current_setting('margoline.queue_start', true), '') = 'on';
  v_len INT; v_mult INT;
  v_machine machines;
  v_prev production_jobs;
  v_shift shifts;
  r production_jobs;
BEGIN
  IF NOT v_from_queue AND NOT production_job_queue_is_manager() THEN
    RAISE EXCEPTION 'Zlecenie na automat może dodać tylko kierownik.';
  END IF;
  IF v_order !~ '^Z/[0-9]+/(0[1-9]|1[0-2])/[0-9]{2}$' THEN
    RAISE EXCEPTION 'Podaj numer zlecenia w formacie Z/numer/miesiąc/rok, np. Z/04/12/26.';
  END IF;
  IF p_assortment IN ('IS PRO 150 cm','IS PRO AIR PASS 150 cm','IS PRO SAFETY 150 cm') THEN v_len := 150; v_mult := 700;
  ELSIF p_assortment IN ('IS PRO 180 cm','IS PRO AIR PASS 180 cm','IS PRO SAFETY 180 cm') THEN v_len := 180; v_mult := 650;
  ELSE RAISE EXCEPTION 'Wybierz prawidłowy asortyment.';
  END IF;
  IF p_labels IS NULL OR p_labels <= 0 OR p_labels > 100000 THEN RAISE EXCEPTION 'Liczba etykiet musi być większa od zera.'; END IF;

  SELECT * INTO v_machine FROM machines WHERE id = p_machine;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nieznany automat.'; END IF;
  IF EXISTS (SELECT 1 FROM production_jobs WHERE order_number = v_order) THEN
    RAISE EXCEPTION 'Zlecenie % już istnieje.', v_order;
  END IF;
  IF NOT v_from_queue AND EXISTS (SELECT 1 FROM production_job_queue WHERE order_number = v_order) THEN
    RAISE EXCEPTION 'Zlecenie % czeka w kolejce — uruchom je z kolejki.', v_order;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('production_job_create:' || p_machine::text));
  SELECT * INTO v_prev FROM production_jobs WHERE machine_id = p_machine AND status = 'active' FOR UPDATE;
  IF FOUND THEN
    IF NOT COALESCE(p_close_previous, false) THEN
      RAISE EXCEPTION 'Na automacie % trwa zlecenie %. Zaznacz zakończenie poprzedniego zlecenia.', v_machine.name, v_prev.order_number;
    END IF;
    UPDATE production_jobs SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = auth.uid() WHERE id = v_prev.id;
    INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
    VALUES (auth.uid(), 'production_job_correction', 'production_jobs', v_prev.id,
      jsonb_build_object('order_number', v_prev.order_number, 'status', 'active'),
      jsonb_build_object('order_number', v_prev.order_number, 'status', 'confirmed',
        'correction_reason', 'Zakończone przez kierownika przy dodaniu zlecenia ' || v_order || ' (przezbrojenie).'));
  END IF;

  SELECT * INTO v_shift FROM shifts WHERE machine_id = p_machine AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1;

  INSERT INTO production_jobs (order_number, assortment_name, assortment_length_cm, label_count, multiplier, calculated_qty,
    machine_id, shift_id, operator_id, shift_type, status)
  VALUES (v_order, p_assortment, v_len, p_labels, v_mult, p_labels * v_mult,
    p_machine, v_shift.id, COALESCE(v_shift.operator_1_id, auth.uid()), v_shift.shift_type::text, 'active')
  RETURNING * INTO r;

  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'production_job_start', 'production_jobs', r.id, NULL,
    jsonb_build_object('order_number', r.order_number, 'assortment_name', r.assortment_name, 'label_count', r.label_count,
      'calculated_qty', r.calculated_qty, 'machine_id', r.machine_id, 'created_by_manager', NOT v_from_queue OR production_job_queue_is_manager(),
      'from_queue', v_from_queue));
  RETURN r;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Zlecenie % już istnieje albo na automacie trwa inne zlecenie. Odśwież listę.', v_order;
END;
$$;
REVOKE ALL ON FUNCTION production_job_create(UUID, TEXT, TEXT, INT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_create(UUID, TEXT, TEXT, INT, BOOLEAN) TO authenticated;

-- ─── Kierownik: dodanie do kolejki ───────────────────────────────────────
CREATE OR REPLACE FUNCTION production_job_queue_add(p_machine UUID, p_order TEXT, p_assortment TEXT, p_labels INT)
RETURNS production_job_queue
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order TEXT := UPPER(TRIM(COALESCE(p_order, '')));
  r production_job_queue;
BEGIN
  IF NOT production_job_queue_is_manager() THEN RAISE EXCEPTION 'Kolejkę zleceń prowadzi kierownik.'; END IF;
  IF v_order !~ '^Z/[0-9]+/(0[1-9]|1[0-2])/[0-9]{2}$' THEN
    RAISE EXCEPTION 'Podaj numer zlecenia w formacie Z/numer/miesiąc/rok, np. Z/04/12/26.';
  END IF;
  IF p_assortment NOT IN ('IS PRO 150 cm','IS PRO AIR PASS 150 cm','IS PRO SAFETY 150 cm',
                          'IS PRO 180 cm','IS PRO AIR PASS 180 cm','IS PRO SAFETY 180 cm') THEN
    RAISE EXCEPTION 'Wybierz prawidłowy asortyment.';
  END IF;
  IF p_labels IS NULL OR p_labels <= 0 OR p_labels > 100000 THEN RAISE EXCEPTION 'Liczba etykiet musi być większa od zera.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM machines WHERE id = p_machine) THEN RAISE EXCEPTION 'Nieznany automat.'; END IF;
  IF EXISTS (SELECT 1 FROM production_jobs WHERE order_number = v_order) THEN RAISE EXCEPTION 'Zlecenie % już istnieje.', v_order; END IF;
  IF EXISTS (SELECT 1 FROM production_job_queue WHERE order_number = v_order) THEN RAISE EXCEPTION 'Zlecenie % jest już w kolejce.', v_order; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('production_job_queue:' || p_machine::text));
  INSERT INTO production_job_queue (machine_id, order_number, assortment_name, label_count, position, created_by)
  VALUES (p_machine, v_order, p_assortment, p_labels,
    COALESCE((SELECT MAX(position) FROM production_job_queue WHERE machine_id = p_machine), 0) + 1, auth.uid())
  RETURNING * INTO r;

  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'production_job_queue', r.id, NULL,
    jsonb_build_object('event', 'queue_add', 'order_number', r.order_number, 'assortment_name', r.assortment_name,
      'label_count', r.label_count, 'machine_id', r.machine_id, 'position', r.position));
  RETURN r;
END;
$$;

-- ─── Kierownik: usunięcie z kolejki ──────────────────────────────────────
CREATE OR REPLACE FUNCTION production_job_queue_remove(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q production_job_queue;
BEGIN
  IF NOT production_job_queue_is_manager() THEN RAISE EXCEPTION 'Kolejkę zleceń prowadzi kierownik.'; END IF;
  DELETE FROM production_job_queue WHERE id = p_id RETURNING * INTO q;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tego zlecenia nie ma już w kolejce. Odśwież listę.'; END IF;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'production_job_queue', q.id, to_jsonb(q),
    jsonb_build_object('event', 'queue_remove', 'order_number', q.order_number));
END;
$$;

-- ─── Kierownik: przesunięcie w górę (-1) / w dół (+1) ────────────────────
CREATE OR REPLACE FUNCTION production_job_queue_move(p_id UUID, p_dir INT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q production_job_queue; n production_job_queue;
BEGIN
  IF NOT production_job_queue_is_manager() THEN RAISE EXCEPTION 'Kolejkę zleceń prowadzi kierownik.'; END IF;
  SELECT * INTO q FROM production_job_queue WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tego zlecenia nie ma już w kolejce. Odśwież listę.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('production_job_queue:' || q.machine_id::text));
  IF p_dir < 0 THEN
    SELECT * INTO n FROM production_job_queue WHERE machine_id = q.machine_id AND position < q.position ORDER BY position DESC LIMIT 1;
  ELSE
    SELECT * INTO n FROM production_job_queue WHERE machine_id = q.machine_id AND position > q.position ORDER BY position LIMIT 1;
  END IF;
  IF n.id IS NULL THEN RETURN; END IF;
  UPDATE production_job_queue SET position = CASE WHEN id = q.id THEN n.position ELSE q.position END WHERE id IN (q.id, n.id);
END;
$$;

-- ─── Start zlecenia z kolejki ────────────────────────────────────────────
-- Kierownik: dowolne zlecenie z kolejki, z przezbrojeniem (p_close_previous) jeśli coś trwa.
-- Operator: tylko PIERWSZE z kolejki automatu, na którym ma otwartą zmianę, i tylko gdy nic na nim nie trwa.
CREATE OR REPLACE FUNCTION production_job_queue_start(p_id UUID, p_close_previous BOOLEAN DEFAULT false)
RETURNS production_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  q production_job_queue;
  v_manager BOOLEAN := production_job_queue_is_manager();
  r production_jobs;
BEGIN
  SELECT * INTO q FROM production_job_queue WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tego zlecenia nie ma już w kolejce. Odśwież ekran.'; END IF;

  IF NOT v_manager THEN
    IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text = 'operator' AND is_active AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Brak dostępu.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM shifts WHERE machine_id = q.machine_id AND ended_at IS NULL
                    AND auth.uid() IN (operator_1_id, operator_2_id)) THEN
      RAISE EXCEPTION 'Zlecenie z kolejki rozpoczyna operator zmiany na tym automacie.';
    END IF;
    IF EXISTS (SELECT 1 FROM production_job_queue WHERE machine_id = q.machine_id AND position < q.position) THEN
      RAISE EXCEPTION 'Najpierw rozpocznij pierwsze zlecenie z kolejki.';
    END IF;
  END IF;

  PERFORM set_config('margoline.queue_start', 'on', true);
  r := production_job_create(q.machine_id, q.order_number, q.assortment_name, q.label_count, v_manager AND COALESCE(p_close_previous, false));
  PERFORM set_config('margoline.queue_start', 'off', true);

  DELETE FROM production_job_queue WHERE id = q.id;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  VALUES (auth.uid(), 'config_change', 'production_job_queue', q.id, to_jsonb(q),
    jsonb_build_object('event', 'queue_start', 'order_number', q.order_number, 'job_id', r.id));
  RETURN r;
END;
$$;

REVOKE ALL ON FUNCTION production_job_queue_add(UUID, TEXT, TEXT, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION production_job_queue_remove(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION production_job_queue_move(UUID, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION production_job_queue_start(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_queue_add(UUID, TEXT, TEXT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION production_job_queue_remove(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION production_job_queue_move(UUID, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION production_job_queue_start(UUID, BOOLEAN) TO authenticated;

COMMIT;
