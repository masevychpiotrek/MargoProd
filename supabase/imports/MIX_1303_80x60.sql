-- MIX_1303_80x60.pdf: 22 etykiet, razem 14781 szt. Uruchom w Supabase SQL Editor (po migracji 104).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
-- POMINIĘTA strona 21: ODRZUT Strzykawka 50 ml Mleczny korpus Nr serii ______________
-- POMINIĘTA strona 24: IS PRO SAFETY / 180 cm PO PRZERÓBCE NR ZLECENIA LICZBA SZTUK __________ _____ szt. Nr serii 29427
INSERT INTO inventory_holds (series_number, order_number, source) VALUES
  ('29439', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29438', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29437', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29440', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29414', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29426', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29425', 'Z/52/06/26', 'MIX_1303_80x60.pdf'),
  ('29428', 'Z/52/06/26', 'MIX_1303_80x60.pdf')
ON CONFLICT DO NOTHING;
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
]'::jsonb);
