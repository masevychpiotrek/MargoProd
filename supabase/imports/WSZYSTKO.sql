-- Serie z etykiet PDF drukowanych poza systemem (strzykawki, Air Pass...) - żeby inwentaryzacja znała ich wyrób i sztuki.
-- Wymaga migracji 102. Osobna tabela: import nie tworzy zleceń produkcyjnych, więc nie zmienia raportów ani planu.
-- Dane dodają pliki z supabase/imports (tworzy je scripts/etykiety-pdf-na-sql.mjs), uruchamiane w Supabase SQL Editor.
--
-- Numer serii NIE jest niepowtarzalny między automatami (Aut3 i Aut4 mają własne liczniki), a kod kreskowy ma sam numer.
-- Gdy jeden numer pasuje do kilku pojemników, inventory_scan zwraca listę i wybiera osoba. Każda etykieta ma klucz L:<id>.

BEGIN;

CREATE TABLE IF NOT EXISTS inventory_labels (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  series_number  TEXT NOT NULL CHECK (series_number = UPPER(TRIM(series_number)) AND LENGTH(series_number) BETWEEN 3 AND 64),
  product        TEXT NOT NULL CHECK (LENGTH(product) BETWEEN 1 AND 120),
  quantity       INT NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  order_number   TEXT,
  source         TEXT NOT NULL,
  imported_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_labels_unique ON inventory_labels(series_number, product, COALESCE(order_number, ''));
ALTER TABLE inventory_labels ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_labels_read ON inventory_labels;
CREATE POLICY inventory_labels_read ON inventory_labels FOR SELECT USING (auth.uid() IS NOT NULL);
GRANT SELECT ON inventory_labels TO authenticated;

-- Wszystko, co może się kryć pod numerem: [{choice, key, kind, product, quantity, order_number}].
CREATE OR REPLACE FUNCTION inventory_candidates(p_code TEXT) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v JSONB; w JSONB;
BEGIN
  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v FROM (
    SELECT 'kit' AS choice, 'K:' || p_code AS key, 'kit' AS kind, j.assortment_name AS product, j.multiplier AS quantity, j.order_number
      FROM production_job_containers c JOIN production_jobs j ON j.id = c.job_id WHERE c.series_number = p_code
    UNION ALL
    SELECT 'label:' || l.id, 'L:' || l.id, 'kit', l.product, l.quantity, l.order_number
      FROM inventory_labels l WHERE l.series_number = p_code) x;
  IF to_regclass('public.chamber_containers') IS NOT NULL THEN
    SELECT jsonb_agg(x) INTO w FROM (
      SELECT 'chamber' AS choice, 'C:' || p_code AS key, 'chamber' AS kind, 'Komora IS PRO' AS product,
        COALESCE(c.quantity, s.pieces_per_container) AS quantity, NULL::text AS order_number
      FROM chamber_containers c LEFT JOIN chamber_machine_settings s ON s.machine_id = c.machine_id WHERE c.series_number = p_code) x;
  END IF;
  RETURN v || COALESCE(w, '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION inventory_candidates(TEXT) FROM PUBLIC;

-- Pozycja, pod którą ten pojemnik jest już policzony. Etykieta mogła zostać zeskanowana przed importem i uzupełniona
-- ręcznie - wtedy ma klucz K:/X: i też jest tym samym pojemnikiem.
CREATE OR REPLACE FUNCTION inventory_counted(p_session UUID, p_code TEXT, p_candidate JSONB, p_only BOOLEAN) RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.id FROM inventory_items i
  WHERE i.session_id = p_session AND (i.item_key = p_candidate->>'key' OR (
    p_candidate->>'key' LIKE 'L:%' AND i.item_key IN ('K:' || p_code, 'X:' || p_code) AND i.product IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM production_job_containers c WHERE c.series_number = p_code)
    AND (i.order_number IS NULL OR i.order_number = p_candidate->>'order_number')
    AND (p_only OR i.product = p_candidate->>'product')))
  ORDER BY i.item_key = p_candidate->>'key' DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION inventory_counted(UUID, TEXT, JSONB, BOOLEAN) FROM PUBLIC;

-- p_kind: NULL = rozpoznaj; 'kit' / 'chamber' z kodu QR; 'kit' / 'chamber' / 'label:<id>' z wyboru osoby.
CREATE OR REPLACE FUNCTION inventory_scan(p_session UUID, p_scan UUID, p_code TEXT, p_kind TEXT, p_order TEXT, p_person TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_code TEXT := UPPER(TRIM(COALESCE(p_code, '')));
  v_person TEXT := LEFT(TRIM(COALESCE(p_person, '')), 60);
  v_order TEXT := NULLIF(UPPER(TRIM(COALESCE(p_order, ''))), '');
  v_all JSONB; v JSONB; c JSONB;
  v_series BOOLEAN;
  r inventory_items;
BEGIN
  IF NOT inventory_is_open(p_session) THEN RETURN jsonb_build_object('result', 'closed'); END IF;
  IF p_scan IS NULL OR LENGTH(v_code) NOT BETWEEN 3 AND 200 OR v_person = '' THEN RAISE EXCEPTION 'Niepełny skan.'; END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('kit','chamber') AND p_kind NOT LIKE 'label:%' THEN RAISE EXCEPTION 'Nieznany rodzaj pozycji.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('inventory:' || p_session || v_code));

  -- Ta sama wysyłka drugi raz (odpowiedź zginęła w sieci) to nie jest dubel.
  SELECT * INTO r FROM inventory_items WHERE session_id = p_session AND scan_id = p_scan;
  IF FOUND THEN RETURN jsonb_build_object('result', 'added', 'item', to_jsonb(r)); END IF;

  v_all := inventory_candidates(v_code);
  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v FROM jsonb_array_elements(v_all) x WHERE CASE
    WHEN p_kind IS NULL THEN true
    WHEN p_kind <> 'kit' THEN x->>'choice' = p_kind
    WHEN v_all @> '[{"choice":"kit"}]' THEN x->>'choice' = 'kit'
    ELSE x->>'choice' LIKE 'label:%' AND (v_order IS NULL OR UPPER(x->>'order_number') = v_order) END;

  -- Ten numer ma kilka różnych pojemników: nie zgadujemy.
  IF jsonb_array_length(v) > 1 THEN
    RETURN jsonb_build_object('result', 'ambiguous', 'code', v_code, 'options', (
      SELECT jsonb_agg(x || jsonb_build_object('counted', inventory_counted(p_session, v_code, x, false) IS NOT NULL)) FROM jsonb_array_elements(v) x));
  END IF;

  c := v->0;
  IF c IS NULL THEN
    IF p_kind LIKE 'label:%' THEN RAISE EXCEPTION 'Tej etykiety już nie ma w bazie. Zeskanuj ponownie.'; END IF;
    v_series := v_code ~ '^([A-Z]-)?[0-9]{5,7}$';
    c := CASE WHEN p_kind = 'chamber' THEN jsonb_build_object('key', 'C:' || v_code, 'kind', 'chamber')
      WHEN p_kind = 'kit' OR v_series THEN jsonb_build_object('key', 'K:' || v_code, 'kind', 'kit')
      ELSE jsonb_build_object('key', 'X:' || v_code, 'kind', 'other') END;
    -- Etykieta spoza systemu (np. rezerwa z PDF): wyrób bierzemy ze zlecenia zapisanego w kodzie QR.
    IF p_kind = 'kit' AND v_order IS NOT NULL THEN
      SELECT c || jsonb_build_object('product', j.assortment_name, 'quantity', j.multiplier, 'order_number', j.order_number) INTO v
        FROM production_jobs j WHERE UPPER(j.order_number) = v_order;
      c := COALESCE(v, c);
    END IF;
  END IF;

  SELECT * INTO r FROM inventory_items WHERE id = inventory_counted(p_session, v_code, c, p_kind IS NULL) FOR UPDATE;
  IF FOUND AND (r.product IS NOT NULL OR c->>'product' IS NULL) THEN
    RETURN jsonb_build_object('result', 'duplicate', 'item', to_jsonb(r));
  END IF;
  -- Policzony wcześniej bez danych: uzupełniamy, nie liczymy drugi raz.
  IF c->>'product' IS NOT NULL THEN
    UPDATE inventory_items SET item_key = c->>'key', kind = c->>'kind', product = c->>'product', quantity = (c->>'quantity')::int, order_number = c->>'order_number'
      WHERE id = (SELECT id FROM inventory_items WHERE session_id = p_session AND code = v_code AND product IS NULL AND kind IN ('kit','other') AND packages = 1 LIMIT 1)
      RETURNING * INTO r;
    IF FOUND THEN RETURN jsonb_build_object('result', 'completed', 'item', to_jsonb(r)); END IF;
  END IF;

  INSERT INTO inventory_items (session_id, item_key, kind, code, product, quantity, order_number, scan_id, scanned_by, person)
  VALUES (p_session, c->>'key', c->>'kind', v_code, c->>'product', (c->>'quantity')::int, c->>'order_number', p_scan, auth.uid(), v_person)
  RETURNING * INTO r;
  RETURN jsonb_build_object('result', 'added', 'item', to_jsonb(r));
END;
$$;
REVOKE ALL ON FUNCTION inventory_scan(UUID, UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION inventory_scan(UUID, UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ─── Import ───────────────────────────────────────────────────────────────
-- Zwraca wynik każdej serii. Istniejących danych nigdy nie nadpisuje; ponowne uruchomienie pliku niczego nie dubluje.
CREATE OR REPLACE FUNCTION inventory_labels_import(p_source TEXT, p_labels JSONB)
RETURNS TABLE(seria TEXT, wyrob TEXT, sztuk INT, wynik TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE x RECORD; l inventory_labels; v_all JSONB; v_done INT; v_other TEXT;
BEGIN
  FOR x IN SELECT UPPER(TRIM(e.series)) AS series, TRIM(e.product) AS product, e.quantity, NULLIF(TRIM(e.order_number), '') AS order_number
           FROM jsonb_to_recordset(p_labels) AS e(series TEXT, product TEXT, quantity INT, order_number TEXT) LOOP
    seria := x.series; wyrob := x.product; sztuk := x.quantity;
    IF EXISTS (SELECT 1 FROM production_job_containers c JOIN production_jobs j ON j.id = c.job_id
               WHERE c.series_number = x.series AND UPPER(j.order_number) = UPPER(x.order_number)) THEN
      wynik := 'POMINIĘTA: ten pojemnik jest już w systemie (to samo zlecenie)'; RETURN NEXT; CONTINUE;
    END IF;
    INSERT INTO inventory_labels (series_number, product, quantity, order_number, source)
    VALUES (x.series, x.product, x.quantity, x.order_number, p_source) ON CONFLICT DO NOTHING;
    wynik := CASE WHEN FOUND THEN 'dodana' ELSE 'już była' END;
    SELECT * INTO l FROM inventory_labels WHERE series_number = x.series AND product = x.product
      AND COALESCE(order_number, '') = COALESCE(x.order_number, '');
    IF l.quantity <> x.quantity THEN
      wynik := format('KONFLIKT: w bazie jest %s szt. (%s)', l.quantity, l.source); RETURN NEXT; CONTINUE;
    END IF;
    v_all := inventory_candidates(x.series);
    IF jsonb_array_length(v_all) > 1 THEN
      SELECT string_agg(concat_ws(' ', o->>'product', o->>'order_number'), ', ') INTO v_other
        FROM jsonb_array_elements(v_all) o WHERE o->>'key' <> 'L:' || l.id;
      wynik := wynik || format('; ten sam numer ma też: %s (przy skanie program zapyta)', v_other);
    ELSE
      -- Zeskanowane wcześniej, czekające w „Do uzupełnienia” (tylko trwająca inwentaryzacja).
      UPDATE inventory_items i SET item_key = 'L:' || l.id, product = l.product, quantity = l.quantity, order_number = l.order_number, kind = 'kit'
        FROM inventory_sessions s
        WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.code = x.series AND i.kind IN ('kit','other')
          AND i.product IS NULL AND i.packages = 1;
      GET DIAGNOSTICS v_done = ROW_COUNT;
      IF v_done > 0 THEN wynik := wynik || ', uzupełniono zeskanowaną'; END IF;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;
-- Tylko SQL Editor (właściciel bazy), nie aplikacja.
REVOKE ALL ON FUNCTION inventory_labels_import(TEXT, JSONB) FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION inventory_labels_import(TEXT, JSONB), inventory_candidates(TEXT), inventory_counted(UUID, TEXT, JSONB, BOOLEAN) FROM %I', r);
    END IF;
  END LOOP;
END $$;

COMMIT;

-- Status jakościowy pojemnika w inwentaryzacji: 'released' (Zwolniony, domyślnie) albo 'held' (Wstrzymany).
-- Wymaga migracji 102 i 103. Nie zmienia produkcji ani zleceń.
--
-- Wstrzymane serie są na osobnej liście (seria + zlecenie, bo sam numer może się powtórzyć między automatami).
-- Status nadaje wyzwalacz, więc działa przy każdym sposobie policzenia pojemnika.

BEGIN;

CREATE TABLE IF NOT EXISTS inventory_holds (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  series_number  TEXT NOT NULL CHECK (series_number = UPPER(TRIM(series_number))),
  order_number   TEXT,
  source         TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_holds_unique ON inventory_holds(series_number, COALESCE(order_number, ''));
ALTER TABLE inventory_holds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_holds_read ON inventory_holds;
CREATE POLICY inventory_holds_read ON inventory_holds FOR SELECT USING (auth.uid() IS NOT NULL);
GRANT SELECT ON inventory_holds TO authenticated;

ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'released' CHECK (status IN ('released','held'));

-- Gdy zlecenie nie jest znane (seria wpisana ręcznie), wystarczy zgodny numer: lepiej wstrzymać niż zwolnić przez pomyłkę.
CREATE OR REPLACE FUNCTION inventory_item_status() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.status := CASE WHEN NEW.kind IN ('kit','other') AND EXISTS (
    SELECT 1 FROM inventory_holds h WHERE h.series_number = NEW.code
      AND (h.order_number IS NULL OR NEW.order_number IS NULL OR UPPER(h.order_number) = UPPER(NEW.order_number)))
    THEN 'held' ELSE 'released' END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION inventory_item_status() FROM PUBLIC;
DROP TRIGGER IF EXISTS inventory_item_status ON inventory_items;
CREATE TRIGGER inventory_item_status BEFORE INSERT OR UPDATE OF code, kind, order_number ON inventory_items
  FOR EACH ROW EXECUTE FUNCTION inventory_item_status();

-- Zmiana listy od razu poprawia pojemniki już policzone w trwającej inwentaryzacji. Zakończone zostają bez zmian.
CREATE OR REPLACE FUNCTION inventory_holds_changed() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE inventory_items i SET code = i.code FROM inventory_sessions s
    WHERE s.id = i.session_id AND s.closed_at IS NULL
      AND i.code = CASE WHEN TG_OP = 'DELETE' THEN OLD.series_number ELSE NEW.series_number END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION inventory_holds_changed() FROM PUBLIC;
DROP TRIGGER IF EXISTS inventory_holds_changed ON inventory_holds;
CREATE TRIGGER inventory_holds_changed AFTER INSERT OR DELETE ON inventory_holds
  FOR EACH ROW EXECUTE FUNCTION inventory_holds_changed();

-- Jak w migracji 102, ale zwolnione i wstrzymane sztuki tego samego wyrobu są osobno.
CREATE OR REPLACE FUNCTION inventory_summary(p_session UUID) RETURNS JSONB
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH i AS (SELECT * FROM inventory_items WHERE session_id = p_session)
  SELECT jsonb_build_object(
    'packages', (SELECT COALESCE(SUM(packages), 0) FROM i),
    'pieces', (SELECT COALESCE(SUM(packages::bigint * quantity), 0) FROM i WHERE product IS NOT NULL),
    'incomplete', (SELECT COUNT(*) FROM i WHERE product IS NULL OR quantity IS NULL),
    'products', (SELECT COALESCE(jsonb_agg(x ORDER BY x.product, x.status DESC), '[]'::jsonb) FROM (
      SELECT product, status, SUM(packages) AS packages, SUM(packages::bigint * quantity) AS pieces
      FROM i WHERE product IS NOT NULL AND quantity IS NOT NULL GROUP BY product, status) x),
    'people', (SELECT COALESCE(jsonb_agg(x ORDER BY x.person), '[]'::jsonb) FROM (
      SELECT person, SUM(packages) AS packages FROM i GROUP BY person) x))
$$;

COMMIT;

-- ═══ Etykiety ═══ (jeden SELECT, bo SQL Editor pokazuje tylko ostatni wynik)
UPDATE inventory_labels l SET product = 'IS PRO AIR PASS 150 cm' WHERE product = 'Infusion Set Air Pass 150 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO AIR PASS 150 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO AIR PASS 150 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion Set Air Pass 150 cm';
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'Infusion SAFETY 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion SAFETY 180 cm';
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'Infusion Set SAFETY 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion Set SAFETY 180 cm';
INSERT INTO inventory_holds (series_number, order_number, source) VALUES
  ('29512', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29416', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31705', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31701', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29404', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29402', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29403', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29401', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29408', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29407', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29406', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29405', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29412', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29410', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29411', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29409', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29515', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29514', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29511', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29513', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29415', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29509', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29510', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31306', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31305', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31401', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31304', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31405', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31404', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31403', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29413', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31402', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31509', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31507', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31506', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31505', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31409', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31408', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31407', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31406', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29420', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29419', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29418', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29417', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31604', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31603', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31602', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31508', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31601', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31511', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31510', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31512', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31208', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31209', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31207', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31206', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29424', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29423', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29422', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29421', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29432', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29431', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29430', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31213', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29429', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31212', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31210', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31211', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31201', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30811', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30810', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30809', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30804', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30802', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30803', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30801', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30806', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30807', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30805', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31214', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31301', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('30808', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29508', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31303', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29436', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29435', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29434', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('29433', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31202', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31203', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31204', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31205', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf'),
  ('31504', 'Z/52/06/26', 'Safety_180cm_95_80x60.pdf')
ON CONFLICT DO NOTHING;
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'Infusion SAFETY 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion SAFETY 180 cm';
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'Infusion Set SAFETY 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion Set SAFETY 180 cm';
UPDATE inventory_labels l SET product = 'IS PRO AIR PASS 180 cm' WHERE product = 'Infusion Set Air Pass 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO AIR PASS 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO AIR PASS 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion Set Air Pass 180 cm';
UPDATE inventory_labels l SET product = 'IS PRO 180 cm Air Stop / Prime Stop' WHERE series_number IN ('Z/24/03/25/96/11/02', 'Z/24/03/25/96/11/03', 'Z/24/03/25/96/11/06', 'Z/24/03/25/96/11/05', 'Z/24/03/25/96/09/04', 'Z/32/07/25/96/05/03') AND product IN ('IS PRO 180 cm', 'Infusion Set IS PRO 180 cm')
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO 180 cm Air Stop / Prime Stop' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO 180 cm Air Stop / Prime Stop' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.code IN ('Z/24/03/25/96/11/02', 'Z/24/03/25/96/11/03', 'Z/24/03/25/96/11/06', 'Z/24/03/25/96/11/05', 'Z/24/03/25/96/09/04', 'Z/32/07/25/96/05/03') AND i.product IN ('IS PRO 180 cm', 'Infusion Set IS PRO 180 cm');
UPDATE inventory_labels l SET product = 'IS PRO 150 cm Air Stop / Prime Stop' WHERE series_number IN ('Z/31/07/25/96/01/04', 'Z/11/08/25/D/4/2', 'Z/11/08/25/D/4/3') AND product IN ('IS PRO 150 cm', 'Infusion Set IS PRO 150 cm')
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO 150 cm Air Stop / Prime Stop' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO 150 cm Air Stop / Prime Stop' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.code IN ('Z/31/07/25/96/01/04', 'Z/11/08/25/D/4/2', 'Z/11/08/25/D/4/3') AND i.product IN ('IS PRO 150 cm', 'Infusion Set IS PRO 150 cm');
INSERT INTO inventory_holds (series_number, order_number, source) VALUES
  ('31501', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29427', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('31503', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29505', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29506', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29507', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29501', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29502', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('31502', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29504', 'Z/52/06/26', 'MIX_24_80x60.pdf'),
  ('29503', 'Z/52/06/26', 'MIX_24_80x60.pdf')
ON CONFLICT DO NOTHING;
DELETE FROM inventory_holds WHERE (series_number, order_number) IN (('29439', 'Z/52/06/26'), ('29438', 'Z/52/06/26'), ('29437', 'Z/52/06/26'), ('29440', 'Z/52/06/26'), ('29414', 'Z/52/06/26'), ('29426', 'Z/52/06/26'), ('29425', 'Z/52/06/26'), ('29428', 'Z/52/06/26'));
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'Infusion SAFETY 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion SAFETY 180 cm';
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'Infusion Set SAFETY 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion Set SAFETY 180 cm';
UPDATE inventory_labels l SET product = 'IS PRO SAFETY 180 cm' WHERE product = 'IS PRO SAFETY / 180 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO SAFETY 180 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO SAFETY 180 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'IS PRO SAFETY / 180 cm';
INSERT INTO inventory_holds (series_number, order_number, source) VALUES
  ('29209', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29210', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29211', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29212', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29301', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29302', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29303', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('29304', 'Z/55/05/26', 'NOWY_Safety_9_80x60.pdf'),
  ('31302', 'Z/52/06/26', 'NOWY_Safety_9_80x60.pdf')
ON CONFLICT DO NOTHING;
SELECT * FROM inventory_labels_import('Etykiety_50ml_25_szt_80x60.pdf', '[
  {"series":"79911","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79912","product":"Strzykawka 50 ml BPP","quantity":728,"order_number":null},
  {"series":"79909","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79910","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79907","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79906","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79904","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79908","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79905","product":"Strzykawka 50 ml BPP","quantity":728,"order_number":null},
  {"series":"79903","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79902","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79815","product":"Strzykawka 50 ml BPP","quantity":520,"order_number":null},
  {"series":"79901","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79802","product":"Strzykawka 50 ml BPP","quantity":451,"order_number":null},
  {"series":"77404","product":"Strzykawka 50 ml B+PP","quantity":798,"order_number":null},
  {"series":"77405","product":"Strzykawka 50 ml B+PP","quantity":780,"order_number":null},
  {"series":"77403","product":"Strzykawka 50 ml B+PP","quantity":763,"order_number":null},
  {"series":"77316","product":"Strzykawka 50 ml BPP","quantity":278,"order_number":null},
  {"series":"77201","product":"Strzykawka 50 ml B+PP","quantity":763,"order_number":null},
  {"series":"70504","product":"Strzykawka 50 ml B+PP","quantity":236,"order_number":null},
  {"series":"70407","product":"Strzykawka 50 ml B+PP","quantity":728,"order_number":null},
  {"series":"77402","product":"Strzykawka 50 ml B+PP","quantity":763,"order_number":null},
  {"series":"70503","product":"Strzykawka 50 ml B+PP","quantity":763,"order_number":null},
  {"series":"77325","product":"Strzykawka 50 ml BPP","quantity":798,"order_number":null},
  {"series":"77401","product":"Strzykawka 50 ml B+PP","quantity":780,"order_number":null}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('IS_PRO_Air_Pass_31_80x60.pdf', '[
  {"series":"38925","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39112","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39127","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39134","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39131","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39135","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39224","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39012","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39011","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39010","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39104","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39105","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39225","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39107","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39119","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39118","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39117","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39116","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39108","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39109","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39110","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39111","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39029","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39028","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39027","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39026","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39002","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39003","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39106","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39005","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"},
  {"series":"39004","product":"IS PRO AIR PASS 150 cm","quantity":700,"order_number":"Z/07/11/26"}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('Strzykawki_50ml_zbiorcze_80x60.pdf', '[
  {"series":"77016","product":"Strzykawka 50 ml B","quantity":676,"order_number":null},
  {"series":"77615","product":"Strzykawka 50 ml B","quantity":825,"order_number":null},
  {"series":"77614","product":"Strzykawka 50 ml B","quantity":815,"order_number":null},
  {"series":"77516","product":"Strzykawka 50 ml B","quantity":832,"order_number":null},
  {"series":"77610","product":"Strzykawka 50 ml B","quantity":780,"order_number":null},
  {"series":"77001","product":"Strzykawka 50 ml B","quantity":839,"order_number":null},
  {"series":"79705","product":"Strzykawka 50 ml PP","quantity":451,"order_number":null},
  {"series":"79718","product":"Strzykawka 50 ml PP","quantity":590,"order_number":null},
  {"series":"79711","product":"Strzykawka 50 ml PP","quantity":205,"order_number":null},
  {"series":"79724","product":"Strzykawka 50 ml PP","quantity":208,"order_number":null},
  {"series":"79604","product":"Strzykawka 50 ml PP","quantity":763,"order_number":null},
  {"series":"79603","product":"Strzykawka 50 ml PP","quantity":780,"order_number":null},
  {"series":"75210","product":"Strzykawka 50 ml PP","quantity":798,"order_number":null},
  {"series":"79611","product":"Strzykawka 50 ml PP","quantity":763,"order_number":null},
  {"series":"79610","product":"Strzykawka 50 ml PP","quantity":763,"order_number":null},
  {"series":"75609","product":"Strzykawka 50 ml Zwykła","quantity":590,"order_number":null},
  {"series":"75610","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79601","product":"Strzykawka 50 ml PP","quantity":798,"order_number":null},
  {"series":"79717","product":"Strzykawka 50 ml PP","quantity":486,"order_number":null},
  {"series":"79606","product":"Strzykawka 50 ml PP","quantity":572,"order_number":null},
  {"series":"79607","product":"Strzykawka 50 ml PP","quantity":763,"order_number":null},
  {"series":"79707","product":"Strzykawka 50 ml PP","quantity":728,"order_number":null},
  {"series":"79515","product":"Strzykawka 50 ml Zwykła","quantity":763,"order_number":null},
  {"series":"79401","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79303","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79514","product":"Strzykawka 50 ml Zwykła","quantity":763,"order_number":null},
  {"series":"79513","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79404","product":"Strzykawka 50 ml Zwykła","quantity":808,"order_number":null},
  {"series":"79411","product":"Strzykawka 50 ml Zwykła","quantity":728,"order_number":null},
  {"series":"79410","product":"Strzykawka 50 ml Zwykła","quantity":746,"order_number":null},
  {"series":"79412","product":"Strzykawka 50 ml Zwykła","quantity":746,"order_number":null},
  {"series":"79511","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79510","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79509","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79512","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79507","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79415","product":"Strzykawka 50 ml Zwykła","quantity":746,"order_number":null},
  {"series":"79508","product":"Strzykawka 50 ml Zwykła","quantity":763,"order_number":null},
  {"series":"79413","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79407","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79408","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79409","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79418","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79417","product":"Strzykawka 50 ml Zwykła","quantity":763,"order_number":null},
  {"series":"79416","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79414","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79420","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79419","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79421","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('Safety_180cm_95_80x60.pdf', '[
  {"series":"29512","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29416","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31705","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31701","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29404","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29402","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29403","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29401","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29408","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29407","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29406","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29405","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29412","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29410","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29411","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29409","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29515","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29514","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29511","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29513","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29415","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29509","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29510","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31306","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31305","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31401","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31304","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31405","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31404","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31403","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29413","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31402","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31509","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31507","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31506","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31505","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31409","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31408","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31407","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31406","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29420","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29419","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29418","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29417","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31604","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31603","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31602","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31508","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31601","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31511","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31510","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31512","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31208","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31209","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31207","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31206","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29424","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29423","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29422","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29421","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29432","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29431","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29430","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31213","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29429","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31212","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31210","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31211","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31201","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30811","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30810","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30809","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30804","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30802","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30803","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30801","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30806","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30807","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30805","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31214","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31301","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"30808","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29508","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31303","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29436","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29435","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29434","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29433","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31202","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31203","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31204","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31205","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31504","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('Strzykawki_100ml_2scale_80x60.pdf', '[
  {"series":"69316","product":"Strzykawka 100 ml","quantity":272,"order_number":null},
  {"series":"69719","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69720","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69721","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69722","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69723","product":"Strzykawka 100 ml","quantity":456,"order_number":null},
  {"series":"69612","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69613","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69614","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69616","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69711","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69615","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69712","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69515","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69516","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69710","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69630","product":"Strzykawka 100 ml","quantity":417,"order_number":null},
  {"series":"69629","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69631","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69635","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69701","product":"Strzykawka 100 ml","quantity":485,"order_number":null},
  {"series":"69623","product":"Strzykawka 100 ml","quantity":456,"order_number":null},
  {"series":"69643","product":"Strzykawka 100 ml","quantity":452,"order_number":null},
  {"series":"69642","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69626","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69622","product":"Strzykawka 100 ml","quantity":456,"order_number":null},
  {"series":"69621","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69620","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69715","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69714","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69713","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69617","product":"Strzykawka 100 ml","quantity":456,"order_number":null},
  {"series":"69641","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69619","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69718","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69717","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69716","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69618","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69632","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69633","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69646","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69645","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69644","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69647","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69634","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69803","product":"Strzykawka 100 ml 2 SCALE","quantity":97,"order_number":null},
  {"series":"69808","product":"Strzykawka 100 ml 2 SCALE","quantity":126,"order_number":null},
  {"series":"69801","product":"Strzykawka 100 ml 2 SCALE","quantity":456,"order_number":null},
  {"series":"69809","product":"Strzykawka 100 ml 2 SCALE","quantity":427,"order_number":null},
  {"series":"69906","product":"Strzykawka 100 ml 2 SCALE","quantity":446,"order_number":null},
  {"series":"69805","product":"Strzykawka 100 ml 2 SCALE","quantity":407,"order_number":null},
  {"series":"69806","product":"Strzykawka 100 ml 2 SCALE","quantity":446,"order_number":null},
  {"series":"69807","product":"Strzykawka 100 ml 2 SCALE","quantity":437,"order_number":null},
  {"series":"69648","product":"Strzykawka 100 ml","quantity":437,"order_number":null},
  {"series":"69611","product":"Strzykawka 100 ml","quantity":456,"order_number":null},
  {"series":"69804","product":"Strzykawka 100 ml 2 SCALE","quantity":427,"order_number":null}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('Strzykawki_50ml_Zwykla_80x60.pdf', '[
  {"series":"79503","product":"Strzykawka 50 ml Zwykła","quantity":815,"order_number":null},
  {"series":"79502","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79501","product":"Strzykawka 50 ml Zwykła","quantity":815,"order_number":null},
  {"series":"79506","product":"Strzykawka 50 ml Zwykła","quantity":850,"order_number":null},
  {"series":"79505","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79504","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79317","product":"Strzykawka 50 ml Zwykła","quantity":813,"order_number":null},
  {"series":"79316","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79315","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79219","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79301","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79302","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79321","product":"Strzykawka 50 ml Zwykła","quantity":884,"order_number":null},
  {"series":"79322","product":"Strzykawka 50 ml Zwykła","quantity":884,"order_number":null},
  {"series":"79323","product":"Strzykawka 50 ml Zwykła","quantity":902,"order_number":null},
  {"series":"79209","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79208","product":"Strzykawka 50 ml Zwykła","quantity":805,"order_number":null},
  {"series":"79212","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79210","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79213","product":"Strzykawka 50 ml Zwykła","quantity":773,"order_number":null},
  {"series":"79211","product":"Strzykawka 50 ml Zwykła","quantity":850,"order_number":null},
  {"series":"79215","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79214","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79218","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79217","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79310","product":"Strzykawka 50 ml Zwykła","quantity":780,"order_number":null},
  {"series":"79216","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null},
  {"series":"79309","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79311","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79313","product":"Strzykawka 50 ml Zwykła","quantity":763,"order_number":null},
  {"series":"79314","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79312","product":"Strzykawka 50 ml Zwykła","quantity":798,"order_number":null},
  {"series":"79127","product":"Strzykawka 50 ml Zwykła","quantity":832,"order_number":null}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('MIX_24_80x60.pdf', '[
  {"series":"25550","product":"IS PRO AIR PASS 180 cm","quantity":650,"order_number":"Z/45/04/26"},
  {"series":"35706","product":"IS PRO AIR PASS 180 cm","quantity":650,"order_number":"Z/42/09/26"},
  {"series":"35705","product":"IS PRO AIR PASS 180 cm","quantity":650,"order_number":"Z/42/09/26"},
  {"series":"25549","product":"IS PRO AIR PASS 180 cm","quantity":650,"order_number":"Z/45/04/26"},
  {"series":"31501","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29427","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31503","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29505","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29506","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29507","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29501","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29502","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"31502","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29504","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29503","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"Z/24/03/25/96/11/02","product":"IS PRO 180 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/24/03/25"},
  {"series":"Z/31/07/25/96/01/04","product":"IS PRO 150 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/31/07/25"},
  {"series":"Z/24/03/25/96/11/03","product":"IS PRO 180 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/24/03/25"},
  {"series":"Z/11/08/25/D/4/2","product":"IS PRO 150 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/11/08/25"},
  {"series":"Z/24/03/25/96/11/06","product":"IS PRO 180 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/24/03/25"},
  {"series":"Z/24/03/25/96/11/05","product":"IS PRO 180 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/24/03/25"},
  {"series":"Z/24/03/25/96/09/04","product":"IS PRO 180 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/24/03/25"},
  {"series":"Z/32/07/25/96/05/03","product":"IS PRO 180 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/32/07/25"},
  {"series":"Z/11/08/25/D/4/3","product":"IS PRO 150 cm Air Stop / Prime Stop","quantity":650,"order_number":"Z/11/08/25"}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('MIXC_Strzykawki_17_80x60.pdf', '[
  {"series":"76515","product":"Strzykawka 50 ml B","quantity":795,"order_number":null},
  {"series":"76520","product":"Strzykawka 50 ml B","quantity":795,"order_number":null},
  {"series":"78902","product":"Strzykawka 50 ml Zwykła","quantity":763,"order_number":null},
  {"series":"78901","product":"Strzykawka 50 ml Zwykła","quantity":728,"order_number":null},
  {"series":"78903","product":"Strzykawka 50 ml Zwykła","quantity":728,"order_number":null},
  {"series":"69604","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69603","product":"Strzykawka 100 ml","quantity":407,"order_number":null},
  {"series":"69602","product":"Strzykawka 100 ml","quantity":466,"order_number":null},
  {"series":"69601","product":"Strzykawka 100 ml","quantity":407,"order_number":null},
  {"series":"69610","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69609","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69608","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69607","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69606","product":"Strzykawka 100 ml","quantity":446,"order_number":null},
  {"series":"69913","product":"Strzykawka 100 ml","quantity":427,"order_number":null},
  {"series":"69912","product":"Strzykawka 100 ml","quantity":407,"order_number":null},
  {"series":"69605","product":"Strzykawka 100 ml","quantity":466,"order_number":null}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('MIX_1303_80x60.pdf', '[
  {"series":"29439","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29438","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29437","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29440","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29414","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29426","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29425","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"29428","product":"IS PRO SAFETY 180 cm po przeróbce","quantity":650,"order_number":"Z/52/06/26"},
  {"series":"76916","product":"Strzykawka 50 ml B","quantity":795,"order_number":null},
  {"series":"76917","product":"Strzykawka 50 ml B","quantity":795,"order_number":null},
  {"series":"76918","product":"Strzykawka 50 ml B","quantity":795,"order_number":null},
  {"series":"74908","product":"Strzykawka 50 ml PP","quantity":640,"order_number":null},
  {"series":"74909","product":"Strzykawka 50 ml PP","quantity":798,"order_number":null},
  {"series":"69701","product":"Strzykawka 50 ml PP","quantity":640,"order_number":null},
  {"series":"78904","product":"Strzykawka 50 ml Zwykła","quantity":740,"order_number":null},
  {"series":"78905","product":"Strzykawka 50 ml Zwykła","quantity":740,"order_number":null},
  {"series":"78906","product":"Strzykawka 50 ml Zwykła","quantity":740,"order_number":null},
  {"series":"69329","product":"Strzykawka 100 ml","quantity":436,"order_number":null},
  {"series":"69330","product":"Strzykawka 100 ml","quantity":436,"order_number":null},
  {"series":"69331","product":"Strzykawka 100 ml","quantity":436,"order_number":null},
  {"series":"76915","product":"Strzykawka 50 ml B","quantity":795,"order_number":null},
  {"series":"76920","product":"Strzykawka 50 ml B","quantity":795,"order_number":null}
]'::jsonb)
UNION ALL
SELECT * FROM inventory_labels_import('NOWY_Safety_9_80x60.pdf', '[
  {"series":"29209","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29210","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29211","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29212","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29301","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29302","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29303","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"29304","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/55/05/26"},
  {"series":"31302","product":"IS PRO SAFETY 180 cm","quantity":650,"order_number":"Z/52/06/26"}
]'::jsonb);
