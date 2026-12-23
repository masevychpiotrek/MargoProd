# Drukowanie etykiet wyrobu (FPS/PD/07-13.01) na drukarkach TSC

MargoLine drukuje etykiety wyrobu (pojemnika) zlecenia IS PRO (100 × 80 mm, Automat 3 — 80 × 60 mm, 300 dpi) przez zwykłe okno
druku przeglądarki. Drukarka TSC jest podłączona przez USB i obsługiwana przez sterownik Windows,
więc nie trzeba instalować żadnego agenta.

## Włączanie (admin)

Drukowanie etykiet i panel „Pojemniki” są **domyślnie wyłączone** i niewidoczne dla nikogo. Muszą być
spełnione dwa warunki:

1. główny przełącznik: *Panel admina → Drukowanie etykiet TSC → Uruchom drukowanie* (migracja 087,
   `app_feature_flags.label_printing`),
2. etykiety włączone **na konkretnym automacie**: *Panel admina → Konfiguracja maszyn → Etykiety TSC i
   pojemniki* (migracja 088, tabela `machine_label_settings`). Tam ustawia się też **bieżący dzień
   produkcyjny** (numer początkowy XXX) i **opcjonalną literę automatu**.

Dzięki temu można testować na jednym automacie — na pozostałych nic się nie zmienia. Każda zmiana trafia do
audytu. Wyłączenie ukrywa funkcję; nadane serie zostają w bazie.

## Pojemnik = etykieta, seria [Z-]XXXYY (instrukcja 5.3.3)

Jeden pojemnik to jedna etykieta zlecenia (700 szt. dla 150 cm, 650 szt. dla 180 cm). Operator w
*Zlecenie produkcyjne → Pojemniki* widzi **bieżący dzień produkcyjny** i **następną serię**, i klika
**Nowy pojemnik — seria … i drukuj**. Seria:

- `Z` — litera automatu (np. A = EW/MA/03, B = EW/MA/04) — **opcjonalna**; bez litery seria to `XXXYY`,
- `XXX` — dzień produkcyjny automatu, ciągły; po 999 cztery cyfry,
- `YY` — kolejny pojemnik w tym dniu na tym automacie (liczony przez wszystkie zlecenia).

Dzień produkcyjny **zmienia się sam** (migracja 091): trwa od 06:00 do 06:00 (zmiany I, II i III), a pierwszy
pojemnik nadany po 06:00 dostaje kolejny numer dnia (XXX+1). Gdy na zmianie I nie ma produkcji, numer zmienia się
przy pierwszym pojemniku na zmianie II albo III; dni bez produkcji nie zużywają numerów. Operator nie ma przycisku
zmiany dnia. Kierownik (*Zlecenia produkcyjne* → szczegóły zlecenia) i admin (*Konfiguracja maszyn*) mogą
poprawić numer dnia ręcznie (nie mniejszy niż ostatnio użyty).

Numer pojemnika `YY` liczy się **przez wszystkie zlecenia** automatu w danym dniu: gdy ostatnia etykieta zlecenia
Z/45/11/26 to 41022, pierwszy pojemnik następnego zlecenia na tym automacie dostaje 41023 (etykieta 1 / N nowego
zlecenia). Po 06:00 następnego dnia produkcyjnego numeracja zaczyna się od XXX01.

Zmiana i ponowny wydruk (migracja 092): pojemnik należy do zmiany, na której go nadano (nie do zmiany, na której
rozpoczęto zlecenie) — ta zmiana jest drukowana na etykiecie. Operator drukuje ponownie (KOPIA) tylko etykiety ze
swojej bieżącej zmiany; etykiety z innych zmian — kierownik. Po nadaniu pojemnika operator odpowiada, czy etykieta
wyszła; „Nie — drukuj jeszcze raz” drukuje ją ponownie bez „KOPIA” (pierwszej nie ma), wydruk jest liczony w bazie.

Zakresy serii i odtworzenie produkcji (migracja 095): kolumna „Seria” w *Zleceniach produkcyjnych* i okno zlecenia
pokazują serie pojemników zlecenia jako zakresy, np. `41101-41122, 41201-41288` (kolejne pojemniki dnia łączone;
przerwa albo nowy dzień = nowy zakres) — funkcja `production_job_series_ranges(uuid[])`. Strona *Odtworzenie produkcji*
(`/manager/traceability`): seria wyrobu albo zeskanowany kod QR etykiety → zlecenie i serie półfabrykatów pojemnika
(stan ze startu pojemnika + wymiany do startu następnego pojemnika / zatwierdzenia zlecenia); numer zlecenia → zakresy
serii i wszystkie pojemniki; seria półfabrykatu → zlecenia i pojemniki, do których weszła (np. przy reklamacji).

Kolejka zleceń i realizacja (migracja 094): panel kierownika *Zlecenia produkcyjne* ma na górze „Na produkcji teraz”
— każdy automat z trwającym zleceniem i kolorowym paskiem realizacji (nadane pojemniki / liczba etykiet, zostało etykiet
i sztuk; tylko automaty z włączonymi etykietami) oraz kolejką kolejnych zleceń. Kierownik dodaje zlecenie przyciskiem
„Dodaj do kolejki”, zmienia kolejność (↑ ↓), usuwa (✕) albo uruchamia od razu (▶, przy trwającym zleceniu — przezbrojenie).
Operator po zatwierdzeniu bieżącego zlecenia widzi następne z kolejki i rozpoczyna je jednym przyciskiem (tylko pierwsze,
tylko na automacie, na którym ma otwartą zmianę). Zlecenie z kolejki nie startuje samo — zatwierdzone przez pomyłkę
zlecenie da się dalej przywrócić do edycji. Wszystkie zmiany kolejki są w audit_logs (`table_name = 'production_job_queue'`).

Historia wydruku (migracja 093): każdy ponowny wydruk zapisuje w audit_logs kto i kiedy drukował
(`new_values.event = 'label_reprint'`). Kierownik widzi w panelu *Zlecenia produkcyjne* → zlecenie → „Historia wydruku
etykiet” wszystkie pojemniki (seria, etykieta, data, zmiana, operator), ich kopie (KOPIA 1, 2… — kto, kiedy) i może
każdą etykietę wydrukować ponownie jako „KOPIA”.

Zabezpieczenia przed duplikatami (baza, migracja 088):

- seria jest unikalna w całej bazie (dwa automaty bez litery z tym samym dniem → błąd z prośbą o literę),
- drugi pojemnik na tym samym automacie w ciągu 30 s jest blokowany (podwójne kliknięcie, dwa tablety),
- serwer sprawdza, że dzień widziany przez operatora jest aktualny,
- ponowny wydruk wymaga potwierdzenia, jest liczony w bazie, a etykieta ma w nagłówku **KOPIA**
  (także gdy kierownik drukuje etykiety już nadanych pojemników),
- liczba pojemników nie może przekroczyć liczby etykiet zlecenia.

## Wydruk przez kierownika

Przycisk **Drukuj etykiety (TSC)**: *Zlecenia produkcyjne* → szczegóły zlecenia. Etykiety rozpoczętych
pojemników mają ich serię i są drukowane jako „KOPIA”; pozostałe mają puste kratki serii do wpisania ręcznie.

Rozmiar etykiety zależy od automatu: **Automat 3 (kod A3) — 80 × 60 mm**, pozostałe — 100 × 80 mm (stała
`MACHINE_LABEL_SIZES` w `src/lib/labelPrint.ts`). Pola są te same, na mniejszej etykiecie tylko ciaśniej. Rozmiar
dotyczy też wydruków kierownika dla zleceń tego automatu. Rolka i papier w sterowniku muszą mieć ten sam rozmiar.

Układ etykiety „ETYKIETA WYROBU” (FPS/PD/07-13.01):
- nagłówek: logo Margomed, nazwa i symbol formularza, numer etykiety `n / liczba etykiet`, ewentualnie „KOPIA”,
- NAZWA WYROBU (asortyment) i liczba sztuk w pojemniku (np. `650 szt.`),
- po lewej: OPERATOR — CZYTELNY PODPIS (imię i nazwisko operatora pojemnika + linia na podpis),
  pod nim NR ZLECENIA, AUTOMAT (oznaczenie EW/MA/03 / EW/MA/04, inne automaty — nazwa), DATA, GODZINA
  (chwila nadania pojemnika) i ZMIANA — puste na etykiecie bez pojemnika,
- po prawej u góry: kwadratowy kod QR z seriami półfabrykatów (12 standardowych + 8 stacji drenu),
- na dole: NR SERII MONTAŻOWEJ — kod kreskowy Code 128 z **tylko serią** w lewym dolnym rogu (jak najdalej
  od kodu QR, żeby czytnik nie łapał obu kodów naraz) i duża seria tekstem (20 pt). Moduł kodu 3 punkty
  300 dpi; przy dłuższej serii węższy, a gdy się nie mieści — sam tekst. Bez pojemnika: 8 pustych kratek.
  Obok PIECZĄTKA KJ.

Logo: `src/assets/margomed-logo.png` (czarne, bez półtonów, wklejane do wydruku jako data URI). Gdy będzie
dostępne logo wektorowe, wystarczy podmienić ten plik.

Treść kodu QR jest w **jednej linii**, pozycje rozdzielone `;` (skaner działający jak klawiatura
zamienia nową linię na Enter i ucina odczyt). Tekst jest w ASCII — polskie litery zamienione na łacińskie,
bo skanery-klawiatury gubią diakrytyki. Brak serii = `-`. Półfabrykaty mają **krótkie nazwy**, żeby kod był
mało gęsty (moduł min. 0,34 mm przy typowych seriach) — z pełnymi nazwami kod miał moduł 0,25 mm
i czytniki nie odczytywały go z wydruku termicznego:

```
ZLEC:Z/05/12/26;SERIA:A-41001;Osl.igly:2611100;Zatyczka:2611101;...;D4P:DR-5507
```

| W kodzie QR | Półfabrykat |
|---|---|
| `Osl.igly` | Osłonka igły biorczej |
| `Zatyczka` | Zatyczka odpowietrznika |
| `Igla` | Igła biorcza |
| `Komora` | Komora kroplowa |
| `Osl.LL` | Osłonka łącznika luer lock |
| `Lacznik` | Łącznik luer lock |
| `Regulator` | Regulator przepływu |
| `Rolka` | Rolka regulatora przepływu |
| `Tasma` | Taśma zabezpieczająca |
| `Filtr pow.` | Filtr powietrza |
| `Filtr pl.` | Filtr płynu |
| `Rozpuszcz.` | Rozpuszczalnik |
| `D1L` … `D4P` | Dren — stacja 1–4, lewa (L) / prawa (P) |

Kod kreskowy (podłużny) zawiera **tylko serię pojemnika** (np. `A-41001`). Do odczytu kodu QR potrzebny jest
czytnik 2D (imager) — czytnik liniowy (1D) odczyta tylko kod kreskowy.

Można wydrukować dowolny zakres numerów, np. ponownie samą etykietę nr 5.

## Jednorazowa konfiguracja stanowiska

1. Zainstaluj sterownik TSC (Seagull / TSC Windows Driver) dla modelu drukarki.
2. *Ustawienia drukarki → Preferencje drukowania → Strona*: utwórz papier **100 × 80 mm** (Automat 3: **80 × 60 mm**)
   i ustaw go jako domyślny. Orientacja: pozioma szerokość 100 mm / 80 mm (tak jak etykieta w rolce).
3. *Opcje*: ustaw szybkość, zaczernienie (darkness) i typ nośnika (przerwa / znacznik) tak, jak
   dla obecnych etykiet; wykonaj kalibrację nośnika.
4. W oknie druku przeglądarki (Chrome/Edge) przy pierwszym wydruku wybierz drukarkę TSC i ustaw:
   - Marginesy: **Brak**,
   - Skala: **Domyślna (100%)**,
   - Nagłówki i stopki: **wyłączone**.
   Przeglądarka zapamięta te ustawienia.

## Druk od razu po kliknięciu (bez okna druku)

Strona WWW sama nie może pominąć okna druku. Robi to przeglądarka uruchomiona z opcją `--kiosk-printing`:
drukuje od razu na **domyślną drukarkę Windows**, z jej domyślnymi ustawieniami (papier w rozmiarze etykiety
ze sterownika; marginesy i skalę bierze ze strony etykiety).

Na komputerze przy drukarce uruchom raz `scripts/Druk-etykiet-bez-okna.bat`. Skrypt:
1. znajduje drukarkę etykiet po sterowniku TSC (nazwa może być inna, np. „AUTOMAT 3”) i — po potwierdzeniu —
   ustawia ją jako domyślną oraz wyłącza „Windows zarządza drukarką domyślną”,
2. tworzy na pulpicie skrót **MargoLine - druk etykiet** (Edge albo Chrome z `--kiosk-printing`,
   osobny profil przeglądarki, okno aplikacji MargoLine).

Etykiety drukuj, otwierając MargoLine **tym skrótem** (za pierwszym razem trzeba się zalogować).
Zwykłe okno przeglądarki dalej pokazuje okno druku. Uwaga: w tym skrócie wszystko (też np. raporty)
drukuje się od razu na drukarkę etykiet.

## Etykieta drukuje się wzdłuż rolki (na dwóch etykietach)

Przeglądarka wysyła stronę 100 × 80 mm jako „poziomą” i niektóre sterowniki TSC obracają ją o 90°.
Wtedy treść idzie wzdłuż rolki i wchodzi na następną etykietę. W panelu drukowania w MargoLine
wybierz **Obrót wydruku → 90°** (albo 270°, jeśli etykieta wyjdzie do góry nogami).
Wybór jest zapamiętywany na danym komputerze.

Jeśli wydruk jest przesunięty albo pojawia się pusta etykieta między wydrukami, sprawdź,
czy rozmiar papieru w sterowniku to dokładnie rozmiar etykiety (100 × 80 mm, Automat 3: 80 × 60 mm) i czy wykonano kalibrację.

Kod: `src/lib/labelPrint.ts` (kod QR i układ etykiety), `src/components/JobLabelPrint.tsx`,
test: `node --test tests/label-print.test.mjs`.
