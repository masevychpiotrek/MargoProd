# Drukowanie etykiet zlecenia IS PRO na drukarkach TSC

MargoLine drukuje etykiety zlecenia produkcyjnego (100 × 80 mm, 300 dpi) przez zwykłe okno druku
przeglądarki. Drukarka TSC jest podłączona przez USB i obsługiwana przez sterownik Windows,
więc nie trzeba instalować żadnego agenta.

Gdzie jest przycisk **Drukuj etykiety (TSC)**:
- operator: *Zlecenie produkcyjne* (pod listą wymian, nad „Skopiuj podgląd zlecenia”),
- kierownik: *Zlecenia produkcyjne* → szczegóły zlecenia.

Na etykiecie są: asortyment, nr zlecenia, seria, numer etykiety `n / liczba etykiet`, ilość szt.
(przelicznik), automat, zmiana, operator, data startu oraz kod Code 128 z numerem serii
(albo z numerem zlecenia, jeśli seria nie jest wpisana). Można wydrukować dowolny zakres,
np. ponownie samą etykietę nr 5.

## Jednorazowa konfiguracja stanowiska

1. Zainstaluj sterownik TSC (Seagull / TSC Windows Driver) dla modelu drukarki.
2. *Ustawienia drukarki → Preferencje drukowania → Strona*: utwórz papier **100 × 80 mm**
   i ustaw go jako domyślny. Orientacja: pionowa.
3. *Opcje*: ustaw szybkość, zaczernienie (darkness) i typ nośnika (przerwa / znacznik) tak, jak
   dla obecnych etykiet; wykonaj kalibrację nośnika.
4. W oknie druku przeglądarki (Chrome/Edge) przy pierwszym wydruku wybierz drukarkę TSC i ustaw:
   - Marginesy: **Brak**,
   - Skala: **Domyślna (100%)**,
   - Nagłówki i stopki: **wyłączone**.
   Przeglądarka zapamięta te ustawienia.

Jeśli wydruk jest przesunięty albo pojawia się pusta etykieta między wydrukami, sprawdź,
czy rozmiar papieru w sterowniku to dokładnie 100 × 80 mm i czy wykonano kalibrację.

Kod: `src/lib/labelPrint.ts` (Code 128 i układ etykiety), `src/components/JobLabelPrint.tsx`,
test: `node --test tests/label-print.test.mjs`.
