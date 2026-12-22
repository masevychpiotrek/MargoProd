# Komora IS PRO na magazyn (półprodukt bez zlecenia)

Operator montuje komory na automacie na magazyn. Automat napełnia jednocześnie dwa pojemniki: **LEWA** i **PRAWA**,
każdy z własną etykietą 100 × 80 mm i serią. Nie ma zlecenia, zmiany IS PRO ani raportów godzinowych, więc sztuki
komór nie wchodzą do produkcji zestawów, OEE i planu.

## Włączenie

1. Uruchom migrację `supabase/migrations/101_chamber_stock_production.sql` (wymaga 088 i 091; tylko dodaje obiekty).
2. *Kierownik → Komora na magazyn → Ustawienia automatów*: włącz automat, podaj dzień początkowy (np. 041)
   i liczbę sztuk w pojemniku.

## Praca operatora

1. *Moja zmiana*: automat → **Komora IS PRO** → Rozpocznij. Nie da się, gdy na automacie trwa zmiana IS PRO (i odwrotnie).
2. Wpisuje serie 7 składników: komora, igła, zatyczka, filtr płynu, filtr powietrza, osłonka igły, mieszanina.
3. **Nowa para** nadaje dwie kolejne serie (LEWA niższa) i drukuje dwie etykiety.
4. **Wymiana** składnika dopisuje nową serię do pojemników otwartych w tej chwili. **Popraw** zastępuje w nich
   pomyłkę; pojemników zamkniętych nie zmienia.
5. Zamyka pojemniki razem albo osobno, z liczbą sztuk.

Założone serie i otwarte pojemniki zostają na automacie dla następnego operatora.

## Seria

`XXXYY`, np. 04101 = dzień 041, pojemnik 01. Licznik jest osobny od IS PRO, więc ten sam numer może mieć zestaw
i komora. Dzień zmienia się sam przy pierwszym pojemniku po 06:00. Przy komorach na dwóch automatach ustaw literę (A-04101).

Kod kreskowy zawiera samą serię. Kod QR zawiera serie składników z chwili wydruku; wymiany zrobione później są
tylko w systemie (*Komora na magazyn* → szukaj po serii, kodzie QR albo serii składnika) i na ponownym wydruku.

## Testy

```
node --test tests/chamber-production-db.test.mjs tests/chamber-label.test.mjs
npx playwright test --config tests/chambers.playwright.config.ts
```
