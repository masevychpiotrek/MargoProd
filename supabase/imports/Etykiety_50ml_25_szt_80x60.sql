-- Etykiety_50ml_25_szt_80x60.pdf: 25 etykiet, razem 17507 szt. Uruchom w Supabase SQL Editor (po migracji 103).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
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
]'::jsonb);
