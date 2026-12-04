-- Lista wyboru przyczyn w raporcie godzinowym (zamiast opisu pisanego ręcznie + poprawiania przez AI).
-- Układ wg obszarów maszyny z instrukcji IR/MA/27 (stacje 1–23) i IR/MA/26 (moduł 2, stacje 24–57, 76–77),
-- kolejność i doprecyzowania wg analizy ~3200 wpisów z VI–XII 2026 (Automat 3 i 4).
--
--   machine_id IS NULL  - lista domyślna (dla automatów, które nie mają własnej listy),
--   machine_id = X      - własna lista automatu X; jeśli automat ma choć jedną pozycję danego typu,
--                         używana jest WYŁĄCZNIE jego lista (bez mieszania z domyślną).
--   report_type         - 'downtime' (komentarz do wyniku) albo 'reject' (komentarz do odrzutu),
--   code                - stały kod zapisywany w hourly_reports.downtime_category / reject_category,
--   options             - doprecyzowanie (np. „Zrywanie filtra”), wybór opcjonalny,
--   station_hints       - przestój: stacje obszaru w kolejności wyświetlania;
--                         odrzut: stacje kontrolne, przy których przyczyna jest podpowiadana (puste = zawsze),
--   station_mode        - 'required' / 'optional' / 'none' - czy operator wybiera stację (przestój),
--   needs_note          - czy krótki opis jest wymagany (tylko „Inne”).
-- Specjalny kod 'stacje_odrzutu' (report_type='reject') nie jest przyczyną - to stacje kontrolne
-- pokazywane w kroku „Która kontrola odrzuca?”.

BEGIN;

CREATE TABLE IF NOT EXISTS issue_presets (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id     UUID REFERENCES machines(id) ON DELETE CASCADE,
  report_type    TEXT NOT NULL CHECK (report_type IN ('downtime','reject')),
  code           TEXT NOT NULL CHECK (code ~ '^[a-z0-9_]+$'),
  label          TEXT NOT NULL CHECK (length(trim(label)) > 0),
  icon           TEXT,
  options        TEXT[] NOT NULL DEFAULT '{}',
  station_hints  INT[] NOT NULL DEFAULT '{}',
  station_mode   TEXT NOT NULL DEFAULT 'required' CHECK (station_mode IN ('required','optional','none')),
  needs_note     BOOLEAN NOT NULL DEFAULT false,
  sort_order     INT NOT NULL DEFAULT 0,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     UUID REFERENCES profiles(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_issue_presets_unique
  ON issue_presets (COALESCE(machine_id, '00000000-0000-0000-0000-000000000000'::uuid), report_type, code);

ALTER TABLE issue_presets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "issue_presets_read" ON issue_presets;
CREATE POLICY "issue_presets_read" ON issue_presets FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "issue_presets_write" ON issue_presets;
CREATE POLICY "issue_presets_write" ON issue_presets FOR ALL
  USING (EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.is_active AND p.deleted_at IS NULL
                 AND p.role::text IN ('manager','admin')))
  WITH CHECK (EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.is_active AND p.deleted_at IS NULL
                 AND p.role::text IN ('manager','admin')));

GRANT SELECT, INSERT, UPDATE, DELETE ON issue_presets TO authenticated;

-- ─── Lista domyślna ─────────────────────────────────────────────────────────
-- Przestoje: obszary maszyny.
INSERT INTO issue_presets (machine_id, report_type, code, label, icon, options, station_hints, station_mode, needs_note, sort_order) VALUES
  (NULL, 'downtime', 'filtr_plynu', 'Filtr płynu', '✂️', ARRAY['Filtr się zrywa','Zabieraki nie trafiają / nie pobierają','Noże / wykrojnik lepią się lub tępe','Zły zgrzew filtra','Kamera 34 odrzuca','Wymiana rolki filtra'], ARRAY[30,32,33,34], 'required', false, 10),
  (NULL, 'downtime', 'dren', 'Dren', '🧵', ARRAY['Dren się zrywa','Źle nawinięty / ułożony','Gubi końcówkę przy przekładaniu','Zła długość (kontrola 6)','Wymiana szpuli'], ARRAY[1,2,3,4,5,6], 'required', false, 20),
  (NULL, 'downtime', 'igla', 'Igła / filtr powietrza / osłonka', '💉', ARRAY['Igła zacina się w szynie','Zła orientacja igły','Filtr powietrza zrywa się / nie montuje','Brak / zła zatyczka','Osłonka nie zakłada się','Igła źle wciśnięta w komorę'], ARRAY[48,50,51,53,38,41,49,52,54,56,57], 'required', false, 30),
  (NULL, 'downtime', 'komora_kroplowa', 'Komora kroplowa (moduł 2)', '🧪', ARRAY['Komora zacina się w szynie','Zła orientacja komory','Łapki nie odkładają / odkładają krzywo','Czujnik nie widzi komory','Komora spada przy transferze'], ARRAY[24,26,29,43,46,25,27,35,44], 'required', false, 40),
  (NULL, 'downtime', 'tasma', 'Taśma zabezpieczająca (papier)', '🔥', ARRAY['Taśma przykleja się do stempli','Taśma się zrywa','Niezgrzana / zły zgrzew','Wymiana / zakładanie taśmy'], ARRAY[17,18,19], 'required', false, 50),
  (NULL, 'downtime', 'wyladunek', 'Kamera końcowa / wyładunek / robot', '🤖', ARRAY['Robot staje / błąd robota','Chwytak nie pobiera zestawów','Niewyładowane zestawy w gniazdach','Kamera 20 zatrzymuje'], ARRAY[20,21,22,23], 'required', false, 60),
  (NULL, 'downtime', 'regulator', 'Regulator / rolka', '⚙️', ARRAY['Regulator zacina się w szynie','Regulator nie obraca się','Pusta misa / podajnik','Rolka nie wciśnięta'], ARRAY[7,8], 'required', false, 70),
  (NULL, 'downtime', 'luer', 'Luer (LLM / LLM-cap)', '🧩', ARRAY['LLM / cap zacina się w szynie','Chwytak nie łączy / gubi','Pusta misa / podajnik','Kamera 11 zatrzymuje'], ARRAY[10,11], 'required', false, 80),
  (NULL, 'downtime', 'wozki', 'Wózki / transfer / kolizje', '🛒', ARRAY['Kolizja wózka','Krzywa bramka – wymiana','Błędy transferu','Bufor stoi'], ARRAY[76,77], 'optional', false, 90),
  (NULL, 'downtime', 'komora_ociekowa', 'Komora ociekowa', '🫙', ARRAY['Komora zacina się w szynie','Chwytak gubi komorę','Kamera 15 zatrzymuje'], ARRAY[14,15,16,12], 'required', false, 100),
  (NULL, 'downtime', 'rozpuszczalnik', 'Rozpuszczalnik (klej)', '💧', ARRAY['Zapchana dysza','Nie dozuje / za mało','Przecieka / zlewa się','Brak kleju w zbiorniku','Wymiana kleju'], ARRAY[9,13,37], 'required', false, 110),
  (NULL, 'downtime', 'jakosc', 'Jakość', '🔍', ARRAY['Czekanie na decyzję jakości','Wstrzymanie przez jakość','Sortowanie / przegląd wyrobów','Wadliwy komponent z dostawy','Pomiary / badania','Wycofanie pojemników'], ARRAY[]::int[], 'none', false, 120),
  (NULL, 'downtime', 'planowane', 'Planowane', '🧹', ARRAY['Sprzątanie / czyszczenie','TPM','Przezbrojenie','Próby / testy'], ARRAY[]::int[], 'none', false, 130),
  (NULL, 'downtime', 'organizacja', 'Organizacja', '👥', ARRAY['Późny start','Wcześniejszy koniec','Brak obsady','Szkolenie / zebranie','Czekanie na UR','Brak materiału'], ARRAY[]::int[], 'none', false, 140),
  (NULL, 'downtime', 'inne', 'Inne', '✏️', ARRAY[]::text[], ARRAY[]::int[], 'optional', true, 150),

-- Odrzut: najpierw stacja kontrolna, potem przyczyna podpowiadana dla tej kontroli.
  (NULL, 'reject', 'stacje_odrzutu', 'Stacje kontrolne', '📍', ARRAY[]::text[], ARRAY[20,11,6,15], 'required', false, 0),
  (NULL, 'reject', 'tasma', 'Taśma / zgrzew (st. 17–19)', '🔥', ARRAY['Przyklejanie do stempli','Niezgrzana','Zerwana taśma','Źle założona taśma'], ARRAY[20], 'none', false, 10),
  (NULL, 'reject', 'dren_wozki', 'Dren 180 cm źle ułożony na wózkach', '🛒', ARRAY[]::text[], ARRAY[20,11,15], 'none', false, 20),
  (NULL, 'reject', 'luer', 'Montaż LLM / LLM-cap (st. 10)', '🧩', ARRAY['Brak LLM / cap','Źle założony','Zacięcia w szynie'], ARRAY[11], 'none', false, 30),
  (NULL, 'reject', 'dren', 'Nawijanie / długość drenu (st. 1–5)', '🧵', ARRAY['Za krótki / za długi','Zerwany dren','Przekładanie końcówki'], ARRAY[6], 'none', false, 40),
  (NULL, 'reject', 'komora_ociekowa', 'Montaż komory (st. 14)', '🫙', ARRAY['Brak komory','Źle włożona','Uszkodzona komora'], ARRAY[15], 'none', false, 50),
  (NULL, 'reject', 'jakosc', 'Wadliwy komponent z dostawy', '🔍', ARRAY['Wypływka na kształtce','Zdeformowana komora','Wadliwy dren'], ARRAY[]::int[], 'none', false, 60),
  (NULL, 'reject', 'kamera', 'Kamera – kalibracja / fałszywy odrzut', '📷', ARRAY['Źle skalibrowana','Fałszywy odrzut','Brudny iluminator'], ARRAY[]::int[], 'none', false, 70),
  (NULL, 'reject', 'nieznana', 'Nie wiem / do sprawdzenia', '❔', ARRAY[]::text[], ARRAY[]::int[], 'none', false, 80),
  (NULL, 'reject', 'inne', 'Inne', '✏️', ARRAY[]::text[], ARRAY[]::int[], 'none', true, 90)
ON CONFLICT DO NOTHING;

-- ─── Własne listy Automatu 3 i 4 (kolejność wg danych) ───────────────────────
INSERT INTO issue_presets (machine_id, report_type, code, label, icon, options, station_hints, station_mode, needs_note, sort_order)
SELECT m.id, g.report_type, g.code, g.label, g.icon, g.options,
       COALESCE(o.hints, g.station_hints), g.station_mode, g.needs_note, COALESCE(o.ord, g.sort_order)
  FROM issue_presets g
  CROSS JOIN machines m
  LEFT JOIN (VALUES
    -- Automat 4: filtr płynu 23%, dren 22%, igła 19%, komora kroplowa 19%, taśma 16%, wyładunek 15%
    ('Automat 4','A4','downtime','filtr_plynu',     10, NULL::int[]),
    ('Automat 4','A4','downtime','dren',            20, ARRAY[1,3,4,2,5,6]),
    ('Automat 4','A4','downtime','igla',            30, NULL),
    ('Automat 4','A4','downtime','komora_kroplowa', 40, NULL),
    ('Automat 4','A4','downtime','tasma',           50, NULL),
    ('Automat 4','A4','downtime','wyladunek',       60, NULL),
    ('Automat 4','A4','downtime','regulator',       70, NULL),
    ('Automat 4','A4','downtime','luer',            80, NULL),
    ('Automat 4','A4','reject',  'stacje_odrzutu',   0, ARRAY[11,20,6,15]),
    -- Automat 3: dren 19%, komora kroplowa 18%, wyładunek 14%, regulator 13%, filtr płynu 12%, luer 11%
    ('Automat 3','A3','downtime','dren',            10, ARRAY[1,4,2,3,5,6]),
    ('Automat 3','A3','downtime','komora_kroplowa', 20, ARRAY[24,26,29,43,46,25,27,35,44]),
    ('Automat 3','A3','downtime','wyladunek',       30, ARRAY[21,23,20,22]),
    ('Automat 3','A3','downtime','regulator',       40, NULL),
    ('Automat 3','A3','downtime','filtr_plynu',     50, NULL),
    ('Automat 3','A3','downtime','luer',            60, NULL),
    ('Automat 3','A3','downtime','tasma',           70, NULL),
    ('Automat 3','A3','downtime','igla',            80, NULL),
    ('Automat 3','A3','reject',  'stacje_odrzutu',   0, ARRAY[11,6,20,15])
  ) AS o(mname, mcode, rt, code, ord, hints)
    ON (o.mname = m.name OR o.mcode = m.code) AND o.rt = g.report_type AND o.code = g.code
 WHERE g.machine_id IS NULL
   AND (m.name IN ('Automat 3','Automat 4') OR m.code IN ('A3','A4'))
ON CONFLICT DO NOTHING;

COMMIT;
