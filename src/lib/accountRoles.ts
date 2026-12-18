import type { Profile } from '@/types/database'

export const roleChoiceKey = (userId: string) => `ml-role-choice:${userId}`

export type OperatorFunction = 'operator' | 'syringe_operator'
export type AccountFunction = OperatorFunction | 'manager'

export function canChooseFunction(profile: Profile | null): boolean {
  return !!profile?.operator_manager_access && profile.is_active && !profile.deleted_at &&
    (profile.role === operatorFunctionOf(profile) || profile.role === 'manager')
}

/** Funkcja operatorska konta z dwiema funkcjami: linie strzykawkowe ('sa') albo IS PRO. */
export function operatorFunctionOf(profile: Pick<Profile, 'operator_line'> | null | undefined): OperatorFunction {
  return profile?.operator_line === 'sa' ? 'syringe_operator' : 'operator'
}

export function roleChoiceState(profile: Profile | null) {
  return { roleChoiceRequired: canChooseFunction(profile) && sessionStorage.getItem(roleChoiceKey(profile!.id)) !== profile!.role }
}
