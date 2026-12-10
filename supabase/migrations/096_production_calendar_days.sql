-- Kalendarz dni roboczych zakladu (zakladka kierownika "Realizacja mies.").
-- Domyslnie pon-pt to dni robocze, sob-nd wolne. Wiersz w tej tabeli nadpisuje
-- domyslna wartosc dla danego dnia: is_workday = false -> dzien wolny (np. swieto),
-- is_workday = true -> dzien roboczy (np. pracujaca sobota).
CREATE TABLE IF NOT EXISTS public.production_calendar_days (
  day         DATE PRIMARY KEY,
  is_workday  BOOLEAN NOT NULL,
  updated_by  UUID REFERENCES public.profiles(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.production_calendar_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "production_calendar_days_read" ON public.production_calendar_days;
CREATE POLICY "production_calendar_days_read" ON public.production_calendar_days FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "production_calendar_days_write" ON public.production_calendar_days;
CREATE POLICY "production_calendar_days_write" ON public.production_calendar_days FOR ALL
  USING (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role IN ('manager', 'admin')
      AND is_active = true AND deleted_at IS NULL
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role IN ('manager', 'admin')
      AND is_active = true AND deleted_at IS NULL
  ));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.production_calendar_days TO authenticated;
GRANT ALL ON public.production_calendar_days TO service_role;

NOTIFY pgrst, 'reload schema';
