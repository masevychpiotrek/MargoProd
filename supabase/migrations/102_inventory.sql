-- Inwentaryzacja magazynu skanerem (panel kierownika). Wymaga migracji 086 i 088; komory (101) są opcjonalne.
-- Migracja WYŁĄCZNIE dodaje obiekty inventory_*; produkcji, zleceń ani etykiet nie zmienia.
--
-- Kilka osób skanuje naraz do jednej otwartej inwentaryzacji. Pojemnik liczy się raz, bo pilnuje tego baza:
-- UNIQUE (session_id, item_key), a nie ekran. item_key:
--   K:<seria>  zestaw (pojemnik zlecenia), także seria wyglądająca jak nasza, której nie ma w systemie,
--   C:<seria>  komora na magazyn (osobny licznik, więc ten sam numer może mieć zestaw i komora),
--   X:<kod>    inny kod (ten sam kod może być na wielu kartonach - kolejne dolicza się świadomie, packages),
--   M:<uuid>   pozycja dodana ręcznie, bez kodu.

BEGIN;

CREATE TABLE IF NOT EXISTS inventory_sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_by  UUID REFERENCES profiles(id),
  closed_at   TIMESTAMPTZ,
  closed_by   UUID REFERENCES profiles(id)
);
-- Najwyżej jedna otwarta: dwie osoby nie zaczną przypadkiem dwóch osobnych spisów.
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_sessions_open ON inventory_sessions((true)) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS inventory_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    UUID NOT NULL REFERENCES inventory_sessions(id) ON DELETE CASCADE,
  item_key      TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('kit','chamber','other','manual')),
  code          TEXT,
  product       TEXT,                                            -- NULL = do uzupełnienia
  quantity      INT CHECK (quantity BETWEEN 1 AND 100000),       -- sztuk w opakowaniu; NULL = do uzupełnienia
  packages      INT NOT NULL DEFAULT 1 CHECK (packages BETWEEN 1 AND 10000),
  order_number  TEXT,
  scan_id       UUID NOT NULL,                                   -- identyfikator skanu z urządzenia (ponowna wysyłka)
  scanned_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  scanned_by    UUID REFERENCES profiles(id),
  person        TEXT NOT NULL,                                   -- kto skanował (dwie osoby mogą mieć jedno konto)
  UNIQUE (session_id, item_key)
);
CREATE INDEX IF NOT EXISTS idx_inventory_items_recent ON inventory_items(session_id, scanned_at DESC);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_sessions','inventory_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (auth.uid() IS NOT NULL)', t || '_read', t);
    EXECUTE format('GRANT SELECT ON %I TO authenticated', t);
  END LOOP;
END $$;
-- Brak polityk zapisu: zmiany wyłącznie przez funkcje poniżej.

-- ─── Sesja ────────────────────────────────────────────────────────────────
-- Gdy ktoś już zaczął, druga osoba dostaje tę samą inwentaryzację.
CREATE OR REPLACE FUNCTION inventory_start(p_name TEXT) RETURNS inventory_sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r inventory_sessions;
BEGIN
  PERFORM production_label_require_role(ARRAY['manager','admin']);
  PERFORM pg_advisory_xact_lock(hashtext('inventory'));
  SELECT * INTO r FROM inventory_sessions WHERE closed_at IS NULL;
  IF FOUND THEN RETURN r; END IF;
  INSERT INTO inventory_sessions (name, started_by) VALUES (
    COALESCE(NULLIF(LEFT(TRIM(p_name), 80), ''), 'Inwentaryzacja ' || TO_CHAR(NOW() AT TIME ZONE 'Europe/Warsaw', 'DD.MM.YYYY')),
    auth.uid()) RETURNING * INTO r;
  RETURN r;
END;
$$;

CREATE OR REPLACE FUNCTION inventory_set_closed(p_session UUID, p_closed BOOLEAN) RETURNS inventory_sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r inventory_sessions;
BEGIN
  PERFORM production_label_require_role(ARRAY['manager','admin']);
  PERFORM pg_advisory_xact_lock(hashtext('inventory'));
  IF NOT p_closed AND EXISTS (SELECT 1 FROM inventory_sessions WHERE closed_at IS NULL AND id <> p_session) THEN
    RAISE EXCEPTION 'Trwa inna inwentaryzacja. Najpierw ją zakończ.';
  END IF;
  UPDATE inventory_sessions SET closed_at = CASE WHEN p_closed THEN COALESCE(closed_at, NOW()) END,
    closed_by = CASE WHEN p_closed THEN COALESCE(closed_by, auth.uid()) END
    WHERE id = p_session RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nie znaleziono inwentaryzacji.'; END IF;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, new_values)
  VALUES (auth.uid(), 'config_change', 'inventory_sessions', p_session, jsonb_build_object('closed', p_closed));
  RETURN r;
END;
$$;

-- Uprawnienia + blokada sesji: zakończenie czeka na trwające zapisy, a po nim nic już nie wejdzie.
CREATE OR REPLACE FUNCTION inventory_is_open(p_session UUID) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s inventory_sessions;
BEGIN
  PERFORM production_label_require_role(ARRAY['manager','admin']);
  SELECT * INTO s FROM inventory_sessions WHERE id = p_session FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nie znaleziono inwentaryzacji.'; END IF;
  RETURN s.closed_at IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION inventory_is_open(UUID) FROM PUBLIC;

-- ─── Skan ─────────────────────────────────────────────────────────────────
-- p_kind: 'kit' / 'chamber' gdy wynika z kodu QR albo z wyboru osoby; NULL = rozpoznaj.
-- Wynik: {result: added | duplicate | completed | ambiguous | closed, item}
CREATE OR REPLACE FUNCTION inventory_scan(p_session UUID, p_scan UUID, p_code TEXT, p_kind TEXT, p_order TEXT, p_person TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_code TEXT := UPPER(TRIM(COALESCE(p_code, '')));
  v_person TEXT := LEFT(TRIM(COALESCE(p_person, '')), 60);
  v_kit BOOLEAN := false;
  v_chamber BOOLEAN := false;
  v_kit_product TEXT; v_kit_qty INT; v_kit_order TEXT;
  v_chamber_qty INT;
  v_kind TEXT; v_key TEXT; v_product TEXT; v_qty INT; v_order TEXT;
  r inventory_items;
BEGIN
  IF NOT inventory_is_open(p_session) THEN RETURN jsonb_build_object('result', 'closed'); END IF;
  IF p_scan IS NULL OR LENGTH(v_code) NOT BETWEEN 3 AND 200 OR v_person = '' THEN RAISE EXCEPTION 'Niepełny skan.'; END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('kit','chamber') THEN RAISE EXCEPTION 'Nieznany rodzaj pozycji.'; END IF;

  IF p_kind IS DISTINCT FROM 'chamber' THEN
    SELECT true, j.assortment_name, j.multiplier, j.order_number INTO v_kit, v_kit_product, v_kit_qty, v_kit_order
      FROM production_job_containers c JOIN production_jobs j ON j.id = c.job_id WHERE c.series_number = v_code;
    v_kit := COALESCE(v_kit, false);
  END IF;
  IF p_kind IS DISTINCT FROM 'kit' AND to_regclass('public.chamber_containers') IS NOT NULL THEN
    SELECT true, COALESCE(c.quantity, s.pieces_per_container) INTO v_chamber, v_chamber_qty
      FROM chamber_containers c LEFT JOIN chamber_machine_settings s ON s.machine_id = c.machine_id WHERE c.series_number = v_code;
    v_chamber := COALESCE(v_chamber, false);
  END IF;
  -- Kod kreskowy ma samą serię, a ten numer ma i zestaw, i komora: nie zgadujemy.
  IF v_kit AND v_chamber THEN RETURN jsonb_build_object('result', 'ambiguous', 'code', v_code); END IF;

  IF v_chamber OR p_kind = 'chamber' THEN
    v_kind := 'chamber'; v_key := 'C:' || v_code; v_product := 'Komora IS PRO'; v_qty := v_chamber_qty;
  ELSIF v_kit OR p_kind = 'kit' OR v_code ~ '^([A-Z]-)?[0-9]{5,7}$' THEN
    v_kind := 'kit'; v_key := 'K:' || v_code; v_product := v_kit_product; v_qty := v_kit_qty; v_order := v_kit_order;
    -- Etykieta spoza systemu (np. rezerwa z PDF): wyrób bierzemy ze zlecenia zapisanego w kodzie QR.
    IF NOT v_kit AND p_order IS NOT NULL THEN
      SELECT j.assortment_name, j.multiplier, j.order_number INTO v_product, v_qty, v_order
        FROM production_jobs j WHERE UPPER(j.order_number) = UPPER(TRIM(p_order));
    END IF;
  ELSE
    v_kind := 'other'; v_key := 'X:' || v_code;
  END IF;

  INSERT INTO inventory_items (session_id, item_key, kind, code, product, quantity, order_number, scan_id, scanned_by, person)
  VALUES (p_session, v_key, v_kind, v_code, v_product, v_qty, v_order, p_scan, auth.uid(), v_person)
  ON CONFLICT (session_id, item_key) DO NOTHING RETURNING * INTO r;
  IF FOUND THEN RETURN jsonb_build_object('result', 'added', 'item', to_jsonb(r)); END IF;

  SELECT * INTO r FROM inventory_items WHERE session_id = p_session AND item_key = v_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pozycję właśnie usunięto. Zeskanuj ponownie.'; END IF;
  -- Ta sama wysyłka drugi raz (odpowiedź zginęła w sieci) to nie jest dubel.
  IF r.scan_id = p_scan THEN RETURN jsonb_build_object('result', 'added', 'item', to_jsonb(r)); END IF;
  -- Najpierw kod kreskowy bez danych, teraz QR z numerem zlecenia: uzupełniamy, nie liczymy drugi raz.
  IF r.product IS NULL AND r.quantity IS NULL AND v_product IS NOT NULL AND v_qty IS NOT NULL THEN
    UPDATE inventory_items SET product = v_product, quantity = v_qty, order_number = v_order WHERE id = r.id RETURNING * INTO r;
    RETURN jsonb_build_object('result', 'completed', 'item', to_jsonb(r));
  END IF;
  RETURN jsonb_build_object('result', 'duplicate', 'item', to_jsonb(r));
END;
$$;

-- ─── Poprawki ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION inventory_add_manual(p_session UUID, p_scan UUID, p_product TEXT, p_quantity INT, p_packages INT, p_person TEXT)
RETURNS inventory_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r inventory_items; v_product TEXT := LEFT(TRIM(COALESCE(p_product, '')), 120);
BEGIN
  IF NOT inventory_is_open(p_session) THEN RAISE EXCEPTION 'Inwentaryzacja jest zakończona.'; END IF;
  IF v_product = '' OR p_quantity IS NULL OR p_packages IS NULL OR p_scan IS NULL OR TRIM(COALESCE(p_person, '')) = '' THEN
    RAISE EXCEPTION 'Podaj wyrób, liczbę sztuk i liczbę opakowań.';
  END IF;
  INSERT INTO inventory_items (session_id, item_key, kind, product, quantity, packages, scan_id, scanned_by, person)
  VALUES (p_session, 'M:' || p_scan, 'manual', v_product, p_quantity, p_packages, p_scan, auth.uid(), LEFT(TRIM(p_person), 60))
  ON CONFLICT (session_id, item_key) DO UPDATE SET product = EXCLUDED.product RETURNING * INTO r;
  RETURN r;
END;
$$;

-- Wyrób i sztuki dla jednej albo wielu pozycji (uzupełnienie nieznanych, niepełny pojemnik).
CREATE OR REPLACE FUNCTION inventory_items_set(p_session UUID, p_ids UUID[], p_product TEXT, p_quantity INT)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_product TEXT := LEFT(TRIM(COALESCE(p_product, '')), 120); n INT;
BEGIN
  IF NOT inventory_is_open(p_session) THEN RAISE EXCEPTION 'Inwentaryzacja jest zakończona.'; END IF;
  IF v_product = '' OR p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Podaj wyrób i liczbę sztuk (1–100000).'; END IF;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values)
  SELECT auth.uid(), 'config_change', 'inventory_items', i.id, jsonb_build_object('product', i.product, 'quantity', i.quantity),
    jsonb_build_object('product', v_product, 'quantity', p_quantity)
  FROM inventory_items i WHERE i.session_id = p_session AND i.id = ANY (p_ids);
  UPDATE inventory_items SET product = v_product, quantity = p_quantity WHERE session_id = p_session AND id = ANY (p_ids);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- Kolejny karton z tym samym kodem: tylko kody inne niż serie pojemników. p_expected chroni przed podwójnym kliknięciem.
CREATE OR REPLACE FUNCTION inventory_add_package(p_item UUID, p_expected INT) RETURNS inventory_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r inventory_items;
BEGIN
  SELECT * INTO r FROM inventory_items WHERE id = p_item;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tej pozycji już nie ma.'; END IF;
  IF NOT inventory_is_open(r.session_id) THEN RAISE EXCEPTION 'Inwentaryzacja jest zakończona.'; END IF;
  IF r.kind <> 'other' THEN RAISE EXCEPTION 'Seria pojemnika jest niepowtarzalna i liczy się tylko raz.'; END IF;
  UPDATE inventory_items SET packages = packages + 1 WHERE id = p_item AND packages = p_expected RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ktoś właśnie zmienił liczbę kartonów. Zeskanuj kod ponownie.'; END IF;
  RETURN r;
END;
$$;

CREATE OR REPLACE FUNCTION inventory_item_delete(p_item UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r inventory_items;
BEGIN
  SELECT * INTO r FROM inventory_items WHERE id = p_item;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT inventory_is_open(r.session_id) THEN RAISE EXCEPTION 'Inwentaryzacja jest zakończona.'; END IF;
  DELETE FROM inventory_items WHERE id = p_item;
  INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values)
  VALUES (auth.uid(), 'config_change', 'inventory_items', p_item, to_jsonb(r));
END;
$$;

-- ─── Podsumowanie (liczone w bazie - lista z API jest ucinana do 1000 wierszy) ─
CREATE OR REPLACE FUNCTION inventory_summary(p_session UUID) RETURNS JSONB
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH i AS (SELECT * FROM inventory_items WHERE session_id = p_session)
  SELECT jsonb_build_object(
    'packages', (SELECT COALESCE(SUM(packages), 0) FROM i),
    'pieces', (SELECT COALESCE(SUM(packages::bigint * quantity), 0) FROM i WHERE product IS NOT NULL),
    'incomplete', (SELECT COUNT(*) FROM i WHERE product IS NULL OR quantity IS NULL),
    'products', (SELECT COALESCE(jsonb_agg(x ORDER BY x.product), '[]'::jsonb) FROM (
      SELECT product, SUM(packages) AS packages, SUM(packages::bigint * quantity) AS pieces
      FROM i WHERE product IS NOT NULL AND quantity IS NOT NULL GROUP BY product) x),
    'people', (SELECT COALESCE(jsonb_agg(x ORDER BY x.person), '[]'::jsonb) FROM (
      SELECT person, SUM(packages) AS packages FROM i GROUP BY person) x))
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'inventory_start(TEXT)', 'inventory_set_closed(UUID, BOOLEAN)', 'inventory_scan(UUID, UUID, TEXT, TEXT, TEXT, TEXT)',
    'inventory_add_manual(UUID, UUID, TEXT, INT, INT, TEXT)', 'inventory_items_set(UUID, UUID[], TEXT, INT)',
    'inventory_add_package(UUID, INT)', 'inventory_item_delete(UUID)', 'inventory_summary(UUID)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO authenticated';
  END LOOP;
END $$;

COMMIT;
