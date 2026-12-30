-- MIXC_Strzykawki_17_80x60.pdf: 17 etykiet, razem 9008 szt. Uruchom w Supabase SQL Editor (po migracji 103).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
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
]'::jsonb);
