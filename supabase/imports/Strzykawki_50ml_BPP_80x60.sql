-- Strzykawki_50ml_BPP_80x60.pdf: 4 etykiet, razem 3017 szt. Uruchom w Supabase SQL Editor (po migracji 103).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
SELECT * FROM inventory_labels_import('Strzykawki_50ml_BPP_80x60.pdf', '[
  {"series":"79912","product":"Strzykawka 50 ml BPP","quantity":728,"order_number":null},
  {"series":"79911","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79910","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null},
  {"series":"79909","product":"Strzykawka 50 ml BPP","quantity":763,"order_number":null}
]'::jsonb);
