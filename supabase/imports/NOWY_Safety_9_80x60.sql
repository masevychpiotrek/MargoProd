-- NOWY_Safety_9_80x60.pdf: 9 etykiet, razem 5850 szt. Uruchom w Supabase SQL Editor (po migracji 104).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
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
