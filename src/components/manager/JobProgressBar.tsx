import { cn } from '@/lib/utils'

/** Kolor paska realizacji: początek - niebieski, połowa - bursztyn, końcówka - szmaragd, komplet - zielony. */
export function progressColor(pct: number): string {
  if (pct >= 100) return 'bg-green-500'
  if (pct >= 75) return 'bg-emerald-400'
  if (pct >= 40) return 'bg-amber-400'
  return 'bg-sky-500'
}

// Realizacja zlecenia liczona z nadanych pojemników (1 etykieta = przelicznik sztuk).
export default function JobProgressBar({ used, total, multiplier, compact = false }: {
  used: number; total: number; multiplier: number; compact?: boolean
}) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
  const left = Math.max(0, total - used)
  const bar = (
    <div className={cn('rounded-full bg-navy-900 overflow-hidden border border-navy-700', compact ? 'h-1.5' : 'h-3')}
      role="progressbar" aria-label="Realizacja zlecenia" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full transition-all', progressColor(pct))} style={{ width: `${pct}%` }} />
    </div>
  )
  if (compact) {
    return <div className="min-w-[90px] space-y-0.5">{bar}<div className="text-[10px] text-navy-400 font-mono">{pct}% · zost. {left.toLocaleString('pl-PL')} et.</div></div>
  }
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-navy-300">Wykonano <b className="text-white font-mono">{used.toLocaleString('pl-PL')}</b> / {total.toLocaleString('pl-PL')} etykiet</span>
        <span className="font-mono font-bold text-white text-sm">{pct}%</span>
      </div>
      {bar}
      <div className="text-xs text-navy-400">
        Zostało <b className="text-white font-mono">{left.toLocaleString('pl-PL')}</b> etykiet · <b className="text-brand font-mono">{(left * multiplier).toLocaleString('pl-PL')}</b> szt.
      </div>
    </div>
  )
}
