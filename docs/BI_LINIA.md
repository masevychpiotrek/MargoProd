# Bezpieczna Igła (BI) — linia produkcyjna

## Założenie

BI działa na tych samych tabelach co IS PRO (`machines`, `shifts`, `hourly_reports`, `is_pro_segments`), rozdzielonych polem `line` (`is_pro` / `bi`) na maszynach i asortymentach. Wszystkie istniejące maszyny i asortymenty dostają `is_pro`, więc IS PRO działa bez zmian. Poprawki panelu operatora i raportów działają od razu na obu liniach.

Na start: produkcja, wpisy godzinowe, przestoje, odrzut i raporty. Bez składników, zleceń produkcyjnych, etykiet i TPM.

## Rola „Operator BI GEN1”

Konto ma rolę `operator` i znacznik `profiles.operator_line = 'bi'` (migracja 097). Admin ustawia ją w Użytkownicy → Rola → „Operator BI GEN1”. Operator BI:

- widzi tylko maszyny BI i tylko asortymenty BI,
- jako drugiego operatora wybiera tylko operatora BI,
- nie ma w menu zleceń produkcyjnych ani TPM.

Baza pilnuje tego samego: zmiany nie da się rozpocząć na maszynie innej linii (`shifts_line_guard`), a asortymentu innej linii nie da się wybrać (`is_pro_segments_line`).

## Maszyny

- **BI GEN1** (`BI1`) — aktywna, 1000 szt/h.
- **BI GEN2** (`BI2`) — zablokowana. Odblokowanie: Konfiguracja maszyn → „🔒 Zablokowana — odblokuj”.

Normę i nazwy zmienia się w Konfiguracji maszyn. Maszyny BI mają własne przyczyny przestojów i odrzutu (edycja: Przyczyny – lista).

## Raporty

Produkcja, Raport dnia, Raport zbiorczy, Eksport i raport zarządu mają przełącznik **IS PRO / Bezpieczna Igła** (`?line=bi`). Raport dnia ma dodatkowo opcję **Linie strzykawkowe** (`?line=sa`, tylko kierownik i admin) — ma ten sam układ co IS PRO i oś czasu „co pracowało, a co stało”; stąd otwiera się też email i eksport. Zastąpiła osobną zakładkę „Raport SA” (`/syringe/reports` przekierowuje tutaj).

Rola **Operator Linii Strzykawkowych - Kierownik** (migracja 100): `operator_manager_access = true` + `operator_line = 'sa'`; po zalogowaniu wybiera funkcję: operator linii strzykawkowych (`syringe_operator`) albo kierownik (`manager`). Domyślnie IS PRO. W „Operatorzy i wyniki” praca na BI jest osobnym źródłem „Bezpieczna Igła”. Zlecenia, plan produkcji i pulpit zleceń pokazują tylko IS PRO.

## Uruchomienie

1. Na docelowej bazie zastosuj kolejno `097_operator_bi_gen1.sql` i `098_bi_line.sql`. Obie są transakcyjne i można je uruchomić ponownie.
2. Migracja tworzy asortyment startowy „Bezpieczna Igła” (`BI`). Zmień jego nazwę albo dodaj właściwe produkty w tabeli `assortments` z `line = 'bi'`.
3. Opublikuj frontend. Bez migracji 098 aplikacja traktuje wszystkie maszyny jako IS PRO, więc kolejność nie psuje IS PRO.

## Weryfikacja

- `node --test tests/bi-line.test.mjs tests/account-roles.test.mjs` — prawdziwy SQL w PGlite: domyślna linia IS PRO, maszyny BI, blokady linii dla zmian i asortymentów, uprawnienia znacznika.
- `npx playwright test --config tests/account-roles.playwright.config.ts` — nadanie roli w panelu admina.
