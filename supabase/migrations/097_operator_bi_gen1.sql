-- Operator BI GEN1: same panel and permissions as an IS PRO operator, but on BI machines.
-- The account keeps role = 'operator' (so every existing RLS policy and RPC
-- applies unchanged); operator_line = 'bi' marks a Bezpieczna Igła (BI) line operator.
BEGIN;
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS operator_line text;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_operator_line_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_operator_line_check
  CHECK (operator_line IS NULL OR (operator_line = 'bi' AND role::text = 'operator' AND NOT operator_manager_access));

CREATE OR REPLACE FUNCTION public.guard_profile_access_changes()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- The switch RPC runs as its trusted owner; direct authenticated profile
  -- updates must never grant roles via the self/password update policy.
  IF current_user NOT IN ('postgres', 'supabase_admin', 'service_role')
     AND coalesce(public.current_user_role(), '') <> 'admin'
     AND (NEW.role IS DISTINCT FROM OLD.role
       OR NEW.operator_manager_access IS DISTINCT FROM OLD.operator_manager_access
       OR NEW.operator_line IS DISTINCT FROM OLD.operator_line
       OR NEW.is_active IS DISTINCT FROM OLD.is_active
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) THEN
    RAISE EXCEPTION 'Tylko administrator może zmieniać uprawnienia konta.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
