-- Plan miesieczny dla linii strzykawkowych (automaty SA).
-- Kierownik wpisuje, ile sztuk dana linia ma zrobic w miesiacu; zakladka
-- "Realizacja miesiaca SA" porownuje to z dobrymi sztukami z wpisow produkcji.
CREATE TABLE IF NOT EXISTS public.sa_monthly_targets (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  year        INT NOT NULL,
  month       INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  machine_id  UUID NOT NULL REFERENCES public.sa_machines(id),
  target_qty  INT NOT NULL DEFAULT 0 CHECK (target_qty >= 0),
  updated_by  UUID REFERENCES public.profiles(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (year, month, machine_id)
);

ALTER TABLE public.sa_monthly_targets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sa_monthly_targets_read" ON public.sa_monthly_targets;
CREATE POLICY "sa_monthly_targets_read" ON public.sa_monthly_targets FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "sa_monthly_targets_insert" ON public.sa_monthly_targets;
CREATE POLICY "sa_monthly_targets_insert" ON public.sa_monthly_targets FOR INSERT
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role IN ('manager', 'admin')
      AND is_active = true AND deleted_at IS NULL
  ));

DROP POLICY IF EXISTS "sa_monthly_targets_update" ON public.sa_monthly_targets;
CREATE POLICY "sa_monthly_targets_update" ON public.sa_monthly_targets FOR UPDATE
  USING (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role IN ('manager', 'admin')
      AND is_active = true AND deleted_at IS NULL
  ));

GRANT SELECT, INSERT, UPDATE ON public.sa_monthly_targets TO authenticated;
GRANT ALL ON public.sa_monthly_targets TO service_role;

NOTIFY pgrst, 'reload schema';
