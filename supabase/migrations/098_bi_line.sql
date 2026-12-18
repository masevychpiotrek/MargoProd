-- Bezpieczna Igła (BI): separate production line on the same production tables as IS PRO.
-- Every existing machine and assortment stays on line 'is_pro', so IS PRO is unchanged.
-- BI GEN1 starts active (1000 szt/h); BI GEN2 is created inactive and is unlocked by
-- an administrator in Konfiguracja maszyn.
BEGIN;

ALTER TABLE public.machines ADD COLUMN IF NOT EXISTS line text NOT NULL DEFAULT 'is_pro';
ALTER TABLE public.machines DROP CONSTRAINT IF EXISTS machines_line_check;
ALTER TABLE public.machines ADD CONSTRAINT machines_line_check CHECK (line IN ('is_pro', 'bi'));
CREATE INDEX IF NOT EXISTS idx_machines_line ON public.machines(line);

ALTER TABLE public.assortments ADD COLUMN IF NOT EXISTS line text NOT NULL DEFAULT 'is_pro';
ALTER TABLE public.assortments DROP CONSTRAINT IF EXISTS assortments_line_check;
ALTER TABLE public.assortments ADD CONSTRAINT assortments_line_check CHECK (line IN ('is_pro', 'bi'));

INSERT INTO public.machines (name, code, department, target_per_hour, is_active, description, line)
VALUES
  ('BI GEN1', 'BI1', 'Bezpieczna Igła', 1000, true,  'Bezpieczna Igła — generacja 1', 'bi'),
  ('BI GEN2', 'BI2', 'Bezpieczna Igła', 1000, false, 'Bezpieczna Igła — generacja 2 (zablokowana do uruchomienia)', 'bi')
ON CONFLICT (code) DO NOTHING;

-- Product to start BI production with; rename or add more in the assortments table.
INSERT INTO public.assortments (name, code, is_active, sort_order, line)
SELECT 'Bezpieczna Igła', 'BI', true, 1000, 'bi'
WHERE NOT EXISTS (SELECT 1 FROM public.assortments WHERE line = 'bi');

-- BI-specific reasons, so BI operators do not get IS PRO stations.
INSERT INTO public.issue_presets (machine_id, report_type, code, label, icon, options, station_hints, station_mode, needs_note, sort_order)
SELECT m.id, p.report_type, p.code, p.label, p.icon, p.options, ARRAY[]::int[], p.station_mode, p.needs_note, p.sort_order
FROM public.machines m
CROSS JOIN (VALUES
  ('downtime', 'awaria',      'Awaria maszyny', '🔧', ARRAY['Zatrzymanie maszyny','Błąd sterownika','Czekanie na UR'], 'none', false, 10),
  ('downtime', 'material',    'Materiał',       '📦', ARRAY['Brak materiału','Wymiana materiału','Wadliwy komponent z dostawy'], 'none', false, 20),
  ('downtime', 'jakosc',      'Jakość',         '🔍', ARRAY['Czekanie na decyzję jakości','Wstrzymanie przez jakość','Sortowanie / przegląd wyrobów'], 'none', false, 30),
  ('downtime', 'planowane',   'Planowane',      '🧹', ARRAY['Sprzątanie / czyszczenie','Przezbrojenie','Próby / testy'], 'none', false, 40),
  ('downtime', 'organizacja', 'Organizacja',    '👥', ARRAY['Późny start','Wcześniejszy koniec','Brak obsady','Szkolenie / zebranie'], 'none', false, 50),
  ('downtime', 'inne',        'Inne',           '✏️', ARRAY[]::text[], 'optional', true, 60),
  ('reject',   'igla',        'Igła',           '💉', ARRAY['Uszkodzona / wygięta igła','Zła orientacja','Brak osłonki','Osłonka nie zatrzaskuje się'], 'none', false, 10),
  ('reject',   'inne',        'Inne',           '✏️', ARRAY[]::text[], 'optional', true, 20)
) AS p(report_type, code, label, icon, options, station_mode, needs_note, sort_order)
WHERE m.line = 'bi'
ON CONFLICT DO NOTHING;

-- An IS PRO shift may only use IS PRO products and a BI shift only BI products.
CREATE OR REPLACE FUNCTION public.guard_segment_line()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (SELECT a.line FROM public.assortments a WHERE a.id = NEW.assortment_id)
     IS DISTINCT FROM
     (SELECT m.line FROM public.shifts s JOIN public.machines m ON m.id = s.machine_id WHERE s.id = NEW.shift_id) THEN
    RAISE EXCEPTION 'Ten asortyment nie należy do linii tej maszyny.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS is_pro_segments_line ON public.is_pro_segments;
CREATE TRIGGER is_pro_segments_line BEFORE INSERT ON public.is_pro_segments
FOR EACH ROW EXECUTE FUNCTION public.guard_segment_line();

-- Operators start shifts only on machines of their own line (BI operator -> BI, others -> IS PRO).
CREATE OR REPLACE FUNCTION public.guard_shift_line()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_machine_line text; v_op uuid; v_op_line text;
BEGIN
  SELECT line INTO v_machine_line FROM public.machines WHERE id = NEW.machine_id;
  FOREACH v_op IN ARRAY ARRAY[NEW.operator_1_id, NEW.operator_2_id] LOOP
    CONTINUE WHEN v_op IS NULL;
    SELECT CASE WHEN operator_line = 'bi' THEN 'bi' ELSE 'is_pro' END INTO v_op_line
    FROM public.profiles WHERE id = v_op AND role::text = 'operator';
    IF v_op_line IS NOT NULL AND v_op_line <> v_machine_line THEN
      RAISE EXCEPTION 'Operator może rozpocząć zmianę tylko na maszynie swojej linii.' USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS shifts_line_guard ON public.shifts;
CREATE TRIGGER shifts_line_guard BEFORE INSERT ON public.shifts
FOR EACH ROW EXECUTE FUNCTION public.guard_shift_line();

NOTIFY pgrst, 'reload schema';
COMMIT;
