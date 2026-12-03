-- Automaty, na których zlecenia zakłada KIEROWNIK (np. Automat 4).
-- Na takim automacie operator nie zakłada zlecenia i nie zmienia jego numeru, asortymentu ani liczby etykiet -
-- tylko wpisuje serie półfabrykatów do zlecenia założonego przez kierownika i je zatwierdza.
-- Kierownik zakłada zlecenie funkcją production_job_create(); trwające zlecenie na automacie może przy tym
-- zakończyć (przezbrojenie na nowy asortyment). Domyślnie wyłączone - pozostałe automaty działają jak dotąd.

BEGIN;

ALTER TABLE machines ADD COLUMN IF NOT EXISTS jobs_by_manager BOOLEAN NOT NULL DEFAULT false;

-- ─── Blokada dla operatora ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION production_job_manager_only_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_machine machines;
BEGIN
  -- SQL Editor / funkcje serwisowe oraz kierownik/admin - bez ograniczeń.
  IF auth.uid() IS NULL OR EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text IN ('manager','admin') AND is_active AND deleted_at IS NULL
  ) THEN RETURN NEW; END IF;

  SELECT * INTO v_machine FROM machines WHERE id = NEW.machine_id;
  IF NOT FOUND OR NOT v_machine.jobs_by_manager THEN
    -- zlecenie przeniesione z automatu kierownika na inny też jest blokowane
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

DROP TRIGGER IF EXISTS trg_production_job_manager_only ON production_jobs;
CREATE TRIGGER trg_production_job_manager_only
  BEFORE INSERT OR UPDATE ON production_jobs
  FOR EACH ROW EXECUTE FUNCTION production_job_manager_only_guard();

-- ─── Kierownik zakłada zlecenie na automat ────────────────────────────────
-- p_close_previous = true: trwające zlecenie na automacie zostaje zatwierdzone (zakończone) - przezbrojenie.
-- Operator zlecenia = operator 1 bieżącej zmiany na automacie (jeśli jest), inaczej kierownik.
CREATE OR REPLACE FUNCTION production_job_create(
  p_machine UUID, p_order TEXT, p_assortment TEXT, p_labels INT, p_close_previous BOOLEAN DEFAULT false
) RETURNS production_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order TEXT := UPPER(TRIM(COALESCE(p_order, '')));
  v_len INT; v_mult INT;
  v_machine machines;
  v_prev production_jobs;
  v_shift shifts;
  r production_jobs;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role::text IN ('manager','admin') AND is_active AND deleted_at IS NULL) THEN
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
      'calculated_qty', r.calculated_qty, 'machine_id', r.machine_id, 'created_by_manager', true));
  RETURN r;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Zlecenie % już istnieje albo na automacie trwa inne zlecenie. Odśwież listę.', v_order;
END;
$$;
REVOKE ALL ON FUNCTION production_job_create(UUID, TEXT, TEXT, INT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_job_create(UUID, TEXT, TEXT, INT, BOOLEAN) TO authenticated;

COMMIT;
