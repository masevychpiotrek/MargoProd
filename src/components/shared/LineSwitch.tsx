import { useSearchParams } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { BI_LINE, IS_PRO_LINE, LINE_LABELS } from '@/lib/productionLines'
import type { ProductionLine } from '@/types/database'

/** Linie strzykawkowe (moduł sa_*) — tylko jako widok raportu, nie linia maszyn IS PRO. */
export const SYRINGE_REPORT_LINE = 'sa' as const
export type ReportLine = ProductionLine | typeof SYRINGE_REPORT_LINE

const REPORT_LINE_LABELS: Record<ReportLine, string> = { ...LINE_LABELS, sa: 'Linie strzykawkowe' }

function setLineParam(setParams: ReturnType<typeof useSearchParams>[1], next: ReportLine) {
  setParams(prev => {
    const p = new URLSearchParams(prev)
    if (next === IS_PRO_LINE) p.delete('line'); else p.set('line', next)
    return p
  }, { replace: true })
}

/** Wybrana linia w raportach kierownika (?line=bi); domyślnie IS PRO. */
export function useSelectedLine(): [ProductionLine, (line: ProductionLine) => void] {
  const [params, setParams] = useSearchParams()
  const line: ProductionLine = params.get('line') === BI_LINE ? BI_LINE : IS_PRO_LINE
  return [line, next => setLineParam(setParams, next)]
}

/** Jak useSelectedLine, ale z linią strzykawkową (?line=sa) — Raport dnia. */
export function useSelectedReportLine(): [ReportLine, (line: ReportLine) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get('line')
  const line: ReportLine = raw === BI_LINE ? BI_LINE : raw === SYRINGE_REPORT_LINE ? SYRINGE_REPORT_LINE : IS_PRO_LINE
  return [line, next => setLineParam(setParams, next)]
}

export default function LineSwitch<L extends ReportLine>({ line, onChange, lines, className }: {
  line: L
  onChange: (line: L) => void
  /** Domyślnie IS PRO i Bezpieczna Igła. */
  lines?: L[]
  className?: string
}) {
  const options = lines ?? ([IS_PRO_LINE, BI_LINE] as L[])
  return (
    <div role="group" aria-label="Linia produkcyjna" className={cn('inline-flex rounded-xl border border-navy-600 bg-navy-900 p-1', className)}>
      {options.map(l => (
        <button key={l} type="button" aria-pressed={line === l} onClick={() => onChange(l)}
          className={cn('rounded-lg px-3 py-1.5 text-xs font-bold transition-all',
            line === l ? 'bg-brand text-navy-950' : 'text-navy-300 hover:text-white')}>
          {REPORT_LINE_LABELS[l]}
        </button>
      ))}
    </div>
  )
}
