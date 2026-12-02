# Drukowanie etykiet półfabrykatu (FPS/PD/07-13.01) na drukarkach TSC

MargoLine drukuje etykiety półfabrykatu zlecenia IS PRO (100 × 80 mm, 300 dpi) przez zwykłe okno
druku przeglądarki. Drukarka TSC jest podłączona przez USB i obsługiwana przez sterownik Windows,
więc nie trzeba instalować żadnego agenta.

Przycisk **Drukuj etykiety (TSC)** jest tylko u kierownika: *Zlecenia produkcyjne* → szczegóły zlecenia.

Układ etykiety odpowiada formularzowi FPS/PD/07-13.01:
- nazwa półfabrykatu (asortyment + automat), przelicznik (np. `700x`), nr etykiety `n`,
- nr zlecenia w kratkach (wypełniony), nr serii w kratkach (wypełniony, jeśli seria jest w zleceniu,
  w przeciwnym razie pusty do wpisania ręcznie),
- kwadratowy kod QR z ostatnio wpisanymi seriami wszystkich półfabrykatów (12 standardowych + 8 stacji drenu),
- pola: czytelny podpis (wypełniony imieniem i nazwiskiem operatora zlecenia), data (data startu zlecenia),
  pieczątka KJ (puste).
- długi nr serii (ponad 12 znaków, np. `SER-A3-20261201-01`) jest drukowany jednym polem zamiast w kratkach.

Treść kodu QR jest w **jednej linii**, pozycje rozdzielone `; ` (skaner działający jak klawiatura
zamienia nową linię na Enter i ucina odczyt). Tekst jest w ASCII — polskie litery zamienione na łacińskie,
bo skanery-klawiatury gubią diakrytyki. Brak serii = `-`:

```
ZLEC: Z/05/12/26; SERIA: A-00302; Oslonka igly biorczej: 2611100/0; ...; Dren Stacja 4 - prawa: DR-5507
```

Można wydrukować dowolny zakres numerów, np. ponownie samą etykietę nr 5.

## Jednorazowa konfiguracja stanowiska

1. Zainstaluj sterownik TSC (Seagull / TSC Windows Driver) dla modelu drukarki.
2. *Ustawienia drukarki → Preferencje drukowania → Strona*: utwórz papier **100 × 80 mm**
   i ustaw go jako domyślny. Orientacja: pozioma szerokość 100 mm (tak jak etykieta w rolce).
3. *Opcje*: ustaw szybkość, zaczernienie (darkness) i typ nośnika (przerwa / znacznik) tak, jak
   dla obecnych etykiet; wykonaj kalibrację nośnika.
4. W oknie druku przeglądarki (Chrome/Edge) przy pierwszym wydruku wybierz drukarkę TSC i ustaw:
   - Marginesy: **Brak**,
   - Skala: **Domyślna (100%)**,
   - Nagłówki i stopki: **wyłączone**.
   Przeglądarka zapamięta te ustawienia.

## Etykieta drukuje się wzdłuż rolki (na dwóch etykietach)

Przeglądarka wysyła stronę 100 × 80 mm jako „poziomą” i niektóre sterowniki TSC obracają ją o 90°.
Wtedy treść idzie wzdłuż rolki i wchodzi na następną etykietę. W panelu drukowania w MargoLine
wybierz **Obrót wydruku → 90°** (albo 270°, jeśli etykieta wyjdzie do góry nogami).
Wybór jest zapamiętywany na danym komputerze.

Jeśli wydruk jest przesunięty albo pojawia się pusta etykieta między wydrukami, sprawdź,
czy rozmiar papieru w sterowniku to dokładnie 100 × 80 mm i czy wykonano kalibrację.

Kod: `src/lib/labelPrint.ts` (kod QR i układ etykiety), `src/components/JobLabelPrint.tsx`,
test: `node --test tests/label-print.test.mjs`.
