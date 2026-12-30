-- IS_PRO_Air_Pass_31_80x60.pdf: 31 etykiet, razem 21700 szt. Uruchom w Supabase SQL Editor (po migracji 103).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
UPDATE inventory_labels l SET product = 'IS PRO AIR PASS 150 cm' WHERE product = 'Infusion Set Air Pass 150 cm'
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = 'IS PRO AIR PASS 150 cm' AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = 'IS PRO AIR PASS 150 cm' FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = 'Infusion Set Air Pass 150 cm';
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
]'::jsonb);
