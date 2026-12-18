import { useSearchParams } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { BI_LINE, IS_PRO_LINE, LINE_LABELS } from '@/lib/productionLines'
import type { ProductionLine } from '@/types/database'

/** Wybrana linia w raportach kierownika (?line=bi); domyślnie IS PRO. */
export function useSelectedLine(): [ProductionLine, (line: ProductionLine) => void] {
  const [params, setParams] = useSearchParams()
  const line: ProductionLine = params.get('line') === BI_LINE ? BI_LINE : IS_PRO_LINE
  const setLine = (next: ProductionLine) => setParams(prev => {
    const p = new URLSearchParams(prev)
    if (next === IS_PRO_LINE) p.delete('line'); else p.set('line', next)
    return p
  }, { replace: true })
  return [line, setLine]
}

export default function LineSwitch({ line, onChange, className }: { line: ProductionLine; onChange: (line: ProductionLine) => void; className?: string }) {
  return (
    <div role="group" aria-label="Linia produkcyjna" className={cn('inline-flex rounded-xl border border-navy-600 bg-navy-900 p-1', className)}>
      {([IS_PRO_LINE, BI_LINE] as ProductionLine[]).map(l => (
        <button key={l} type="button" aria-pressed={line === l} onClick={() => onChange(l)}
          className={cn('rounded-lg px-3 py-1.5 text-xs font-bold transition-all',
            line === l ? 'bg-brand text-navy-950' : 'text-navy-300 hover:text-white')}>
          {LINE_LABELS[l]}
        </button>
      ))}
    </div>
  )
}
