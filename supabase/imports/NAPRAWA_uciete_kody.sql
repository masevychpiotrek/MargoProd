-- Ucięte skany długich kodów (np. „/25/96/11/02” zamiast „Z/24/03/25/96/11/02”) w otwartej inwentaryzacji.
-- Pojemnik policzony już pod pełnym kodem: ucięty wpis znika (inaczej byłby policzony dwa razy).
-- W przeciwnym razie ucięty wpis dostaje pełny kod, wyrób i sztuki. Można uruchomić ponownie.
WITH cut AS (
  SELECT i.id, i.session_id, i.code, count(l.id) AS hits, min(l.id::text) AS label_id
  FROM inventory_items i
  JOIN inventory_sessions s ON s.id = i.session_id AND s.closed_at IS NULL
  LEFT JOIN inventory_labels l ON right(l.series_number, length(i.code)) = i.code AND l.series_number LIKE 'Z/%' AND l.series_number <> i.code
  WHERE i.code LIKE '/%' AND length(i.code) >= 8 AND i.product IS NULL AND i.packages = 1
  GROUP BY i.id
), plan AS (
  SELECT c.*, l.series_number, l.product, l.quantity, l.order_number,
    EXISTS (SELECT 1 FROM inventory_items x WHERE x.session_id = c.session_id AND x.id <> c.id
      AND (x.item_key = 'L:' || l.id OR x.code = l.series_number)) AS counted
  FROM cut c LEFT JOIN inventory_labels l ON c.hits = 1 AND l.id::text = c.label_id
), removed AS (
  DELETE FROM inventory_items i USING plan p WHERE i.id = p.id AND p.hits = 1 AND p.counted RETURNING i.id
), fixed AS (
  UPDATE inventory_items i SET code = p.series_number, item_key = 'L:' || p.label_id, kind = 'kit',
    product = p.product, quantity = p.quantity, order_number = p.order_number
  FROM plan p WHERE i.id = p.id AND p.hits = 1 AND NOT p.counted RETURNING i.id
)
SELECT p.code AS uciety_kod, p.series_number AS pelny_kod, p.product AS wyrob, p.quantity AS sztuk,
  CASE WHEN r.id IS NOT NULL THEN 'usunięty: pojemnik był już policzony pod pełnym kodem'
    WHEN f.id IS NOT NULL THEN 'poprawiony'
    WHEN p.hits = 0 THEN 'BRAK ETYKIETY W BAZIE - uruchom najpierw WSZYSTKO.sql'
    ELSE 'NIEJEDNOZNACZNY - zostawiony' END AS wynik
FROM plan p LEFT JOIN removed r ON r.id = p.id LEFT JOIN fixed f ON f.id = p.id
ORDER BY p.code;
