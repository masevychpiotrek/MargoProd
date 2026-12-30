-- MIX_24_80x60.pdf: 24 etykiet, razem 15600 szt. Uruchom w Supabase SQL Editor (po migracji 104).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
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
]'::jsonb);
