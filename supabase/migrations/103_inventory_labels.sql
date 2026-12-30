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
