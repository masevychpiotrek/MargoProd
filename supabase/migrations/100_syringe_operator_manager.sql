-- "Operator Linii Strzykawkowych - Kierownik": like "Operator i kierownik" (080),
-- but the operator function is the syringe line (role syringe_operator).
-- The account carries operator_manager_access = true and operator_line = 'sa';
-- role stays the active function (syringe_operator or manager), so existing
-- RLS policies and RPCs keep enforcing the chosen permissions.
BEGIN;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_operator_manager_access_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_operator_manager_access_check
  CHECK (NOT operator_manager_access OR role::text IN ('operator', 'manager', 'syringe_operator'));

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_operator_line_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_operator_line_check
  CHECK (
    -- A syringe operator with both functions must carry the 'sa' marker.
    (operator_line IS NULL AND NOT (operator_manager_access AND role::text = 'syringe_operator'))
    OR (coalesce(operator_line, '') = 'bi' AND role::text = 'operator' AND NOT operator_manager_access)
    OR (coalesce(operator_line, '') = 'sa' AND operator_manager_access AND role::text IN ('syringe_operator', 'manager'))
  );

CREATE OR REPLACE FUNCTION public.switch_operator_manager_role(p_role text)
RETURNS public.profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_profile public.profiles;
  v_old_role text;
  v_operator_role text;
BEGIN
  IF auth.uid() IS NULL OR p_role IS NULL OR p_role NOT IN ('operator', 'syringe_operator', 'manager') THEN
    RAISE EXCEPTION 'Niedozwolona funkcja.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid() FOR UPDATE;
  IF NOT FOUND OR NOT v_profile.is_active OR v_profile.deleted_at IS NOT NULL
     OR NOT v_profile.operator_manager_access
     OR v_profile.role::text NOT IN ('operator', 'syringe_operator', 'manager') THEN
    RAISE EXCEPTION 'Nie masz przypisanych obu funkcji. Skontaktuj się z administratorem.' USING ERRCODE = '42501';
  END IF;
  -- The operator function this account may take: syringe line or IS PRO.
  v_operator_role := CASE WHEN v_profile.operator_line = 'sa' THEN 'syringe_operator' ELSE 'operator' END;
  IF p_role <> 'manager' AND p_role <> v_operator_role THEN
    RAISE EXCEPTION 'Niedozwolona funkcja.' USING ERRCODE = '42501';
  END IF;
  v_old_role := v_profile.role::text;
  UPDATE public.profiles SET role = p_role::public.user_role, updated_at = now()
  WHERE id = auth.uid() RETURNING * INTO v_profile;
  IF v_old_role <> p_role THEN
    INSERT INTO public.audit_logs(user_id, action, table_name, record_id, old_values, new_values)
    VALUES(auth.uid(), 'user_update', 'profiles', auth.uid(),
      jsonb_build_object('role', v_old_role), jsonb_build_object('role', p_role, 'method', 'function_selection'));
  END IF;
  RETURN v_profile;
END;
$$;
REVOKE ALL ON FUNCTION public.switch_operator_manager_role(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.switch_operator_manager_role(text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
