# Skanowanie półfabrykatów z etykietą miejsca (poka-yoke)

Operator nie wpisuje serii do pola przy komputerze. Przy każdym miejscu półfabrykatu wisi etykieta 65 × 50 mm
z kodem miejsca. Operator skanuje **najpierw etykietę miejsca, potem etykietę półfabrykatu**, a seria trafia
do właściwego miejsca aktywnego zlecenia. Może przy tym być daleko od komputera. Po powrocie do stanowiska
widzi listę **„Skany do sprawdzenia”** i klika **„Sprawdziłem”**.

Przy drenach (bez czytnika) to samo robi się tabletem: **Skanuj aparatem**. Aparat zostaje włączony
i czyta kolejno kod miejsca i serię.

## Włączanie (domyślnie wyłączone)

1. Uruchom migrację `supabase/migrations/099_semi_product_scanning.sql`. Migracja tylko dodaje obiekty:
   istniejące tabele, dane i funkcje się nie zmieniają.
2. *Panel admina → Skanowanie półfabrykatów (poka-yoke) → Uruchom skanowanie* (`app_feature_flags.semi_product_scanning`).
3. *Panel admina → Konfiguracja maszyn → automat → Skanowanie półfabrykatów → Włączone na tym automacie*
   (`machine_scan_settings`, admin albo kierownik).

Dopóki oba przełączniki nie są włączone, ekran zlecenia działa dokładnie jak dotąd. Każda zmiana przełącznika
trafia do audytu (`config_change`).

## Pozycje wpisywane na razie ręcznie

Taśma zabezpieczająca, filtr powietrza, filtr płynu i rozpuszczalnik nie mają jeszcze kodów. W trybie skanowania
mają na liście znaczek **✍️ wpis ręczny** i stałe pole: wpisujesz serię i naciskasz Enter albo „Zapisz serię”.
Wymiana: „Wymiana”, nowa seria, „Zatwierdź wymianę”. Po zapisie kursor wychodzi z pola, więc kolejny skan
czytnika trafia do panelu skanowania. Pozostałe pozycje mają znaczek **📷 skan**.

Lista jest w `MANUAL_ENTRY_COMPONENT_KEYS` (`src/lib/productionJobs.ts`). Gdy te półfabrykaty dostaną kody,
wystarczy usunąć je z listy i wydrukować ich etykiety miejsc.

## Co widzi operator

- Po skanie **nie otwiera się żadne okno** do zamknięcia. Wynik pojawia się na stronie zlecenia, w panelu
  „Skanowanie półfabrykatów”: duży kafel z nazwą miejsca i numerem serii oraz wpis na liście „Skany do sprawdzenia”.
- Kolory i emotki: ✅ zielony = zapisano, 🔄 pomarańczowy = wymiana, ➖ niebieski = bez zmian (ta sama seria),
  ❌ czerwony = nie zapisano, 📡 = skan nie dotarł do bazy. 📍 = wybrane miejsce czeka na serię (60 s).
- Na liście półfabrykatów numer serii jest duży: ✅ zielony po zapisie, 🔔 pomarańczowy, gdy skan czeka na
  „Sprawdziłem”, ⏳ „Brak wpisu”, gdy pozycja jest pusta.
- Tablet przy drenach: „Skanuj aparatem” otwiera okno aparatu, które zostaje otwarte do kolejnych skanów i pokazuje
  ten sam kafel z wynikiem. Zamyka się je przyciskiem „Zakończ skanowanie”.

## Etykiety miejsc 65 × 50 mm

*Konfiguracja maszyn → automat → Drukuj etykiety miejsc*: wszystkie skanowane (16, bez czterech pozycji ręcznych)
albo jedna (gdy trzeba wymienić uszkodzoną albo dodać pozycję, która dostała kod).

- Kod miejsca: `PY-<kod automatu>-<NN>`, np. `PY-A3-01`. `NN` to `sort_order` pozycji zlecenia
  (01–12 półfabrykaty, 13–20 stacje drenu), zgodnie z `STANDARD_COMPONENTS` / `DREN_COMPONENTS`.
- **Domyślnie kod QR** z treścią `PY-A3-01`: aparat tabletu czyta go pod każdym kątem (poziomo, pionowo, ukośnie,
  do góry nogami) i z większej odległości niż kod kreskowy. Kody serii na półfabrykatach i drenach zostają kreskowe.
- Opcja **Kod na etykiecie → Kreskowy** drukuje Code128 `PYA301` (bez myślników, grubsze kreski) - dla czytnika,
  który nie czyta QR. Aplikacja rozpoznaje wszystkie trzy zapisy: QR, `PYA301` i starsze etykiety `PY-A3-01`.
- Na etykiecie: oznaczenie automatu (EW/MA/03), nazwa miejsca, kod (QR albo kreskowy) i ten sam kod jako tekst.
- Czytnik ręczny przy półfabrykatach musi czytać kody 2D (QR). Sprawdź to przed wymianą etykiet: zeskanuj QR
  do Notatnika. Jeśli nic się nie wpisze, drukuj przy tych miejscach wariant kreskowy.
- W sterowniku TSC ustaw papier **65 × 50 mm** i skalę **100 %**. Obrót działa tak samo jak przy etykietach
  wyrobu (to samo ustawienie przeglądarki).
- Etykiety drukuje się raz: zalaminuj je albo wydrukuj na folii i naklej przy miejscach.
- Przed naklejeniem zeskanuj jedną etykietę czytnikiem do Notatnika. Powinien się wpisać tekst `PY-A3-01`.

## Jak działa skan

| Skan | Wynik |
|---|---|
| etykieta miejsca | miejsce wybrane na 60 s (duży napis „Wybrane miejsce”) |
| druga etykieta miejsca | zmiana wybranego miejsca |
| seria po etykiecie miejsca | zapis: pierwszy wpis albo **wymiana** z historią (jak ręcznie) |
| ta sama seria co obecna | „bez zmian” |
| seria bez etykiety miejsca / po 60 s | **nie zapisano**, błąd na liście |
| etykieta miejsca innego automatu | **nie zapisano**, błąd na liście |
| zlecenie zatwierdzone albo brak zlecenia | **nie zapisano**, błąd na liście |

Każdy błąd kasuje wybrane miejsce: po pomyłce zaczyna się od etykiety miejsca. Wszystkie skany, także błędne,
są w tabeli `production_job_scans` (kto, kiedy, skąd: czytnik/aparat, kto potwierdził). Zapis serii idzie
do tych samych tabel co wpis ręczny (`production_job_components`, `production_job_component_history`,
`audit_logs` z `source = scan_scanner / scan_camera`), więc *Odtworzenie produkcji*, raporty i kopiowanie
zlecenia działają bez zmian.

Pozycje z niepotwierdzonymi skanami są na liście półfabrykatów podświetlone. Wpis ręczny zostaje jako zapas:
przy pozycji jest link „wpisz ręcznie”.

## Wymagania stanowiska

- **Czytnik działa jak klawiatura** i kończy kod Enterem (albo Tabem). Aplikacja rozpoznaje skan po szybkości
  znaków; zwykłe pisanie na klawiaturze nie jest traktowane jako skan, a w polach tekstowych czytnik
  nie jest przechwytywany.
- **Okno MargoLine musi być aktywne.** Gdy nie jest, panel pokazuje czerwone ostrzeżenie, bo czytnik pisałby
  do innego programu. Komputer przy automacie powinien mieć tylko MargoLine na pełnym ekranie.
- Ekran nie wygasa, póki panel skanowania jest otwarty (Wake Lock, jeśli przeglądarka go obsługuje).
- Czytnik bezprzewodowy poza zasięgiem często zapamiętuje skany i wysyła je po powrocie. Kolejność się zgadza,
  ale godzina na liście jest godziną dotarcia skanu.
- Gdy skan nie dotrze do bazy (brak sieci), panel pokazuje to na czerwono jako „nie dotarł do bazy — nic nie
  zapisano”. Taki skan trzeba powtórzyć.

## Testy

```
npm run test:scan
npm run test:scan:ui
```
