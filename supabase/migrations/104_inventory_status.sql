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
