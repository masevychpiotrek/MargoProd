import type { ProductionLine, Profile } from '@/types/database'

export const IS_PRO_LINE: ProductionLine = 'is_pro'
export const BI_LINE: ProductionLine = 'bi'

export const LINE_LABELS: Record<ProductionLine, string> = {
  is_pro: 'IS PRO',
  bi: 'Bezpieczna Igła'
}

/** Linia, na której pracuje operator: znacznik BI albo domyślnie IS PRO. */
export function profileLine(profile: Pick<Profile, 'operator_line'> | null | undefined): ProductionLine {
  return profile?.operator_line === 'bi' ? BI_LINE : IS_PRO_LINE
}

/** Linia maszyny; maszyny sprzed migracji 098 (bez kolumny) należą do IS PRO. */
export function machineLine(machine: { line?: ProductionLine | null } | null | undefined): ProductionLine {
  return machine?.line === 'bi' ? BI_LINE : IS_PRO_LINE
}

export function isBiOperator(profile: Pick<Profile, 'role' | 'operator_line'> | null | undefined): boolean {
  return profile?.role === 'operator' && profile.operator_line === 'bi'
}
