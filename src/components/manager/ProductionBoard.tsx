import { useEffect, useState } from 'react'
import { IS_PRO_LINE, machineLine } from '@/lib/productionLines'
import { ArrowDown, ArrowUp, Play, X, Factory, ListOrdered } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { ASSORTMENTS, calculateQty } from '@/lib/productionJobs'
import JobProgressBar from '@/components/manager/JobProgressBar'
import type { Machine, ProductionJob, ProductionJobQueueItem } from '@/types/database'

type BoardJob = ProductionJob & { operator?: { full_name: string } | { full_name: string }[] | null }
type BoardMachine = Pick<Machine, 'id' | 'name' | 'code' | 'jobs_by_manager'>

const one = <T,>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : v ?? undefined)
const multiplierOf = (assortment: string) => ASSORTMENTS.find(a => a.name === assortment)?.multiplier ?? 0

/** Liczba nadanych pojemników (etykiet) na zlecenie - podstawa paska realizacji. */
export async function fetchContainerCounts(jobIds: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  if (jobIds.length === 0) return counts
  const { data, error } = await supabase.from('production_job_containers').select('job_id').in('job_id', jobIds).range(0, 49_999)
  if (error) return counts
  for (const row of (data ?? []) as { job_id: string }[]) counts[row.job_id] = (counts[row.job_id] ?? 0) + 1
  return counts
}

// „Na produkcji teraz” w panelu kierownika: każdy automat z trwającym zleceniem (kolorowy pasek realizacji)
// i kolejką kolejnych zleceń (migracja 094) - kolejność, usuwanie, uruchomienie od razu (przezbrojenie).
export default function ProductionBoard({ jobs, refreshKey, onChanged, onOpenJob, onProgress }: {
  jobs: BoardJob[]
  refreshKey: number
  onChanged: () => void
  onOpenJob: (jobId: string) => void
  onProgress?: (counts: Record<string, number>) => void
}) {
  const [machines, setMachines] = useState<BoardMachine[]>([])
  const [queue, setQueue] = useState<ProductionJobQueueItem[]>([])
  const [queueMissing, setQueueMissing] = useState(false)
  const [labelsOn, setLabelsOn] = useState<Set<string>>(new Set())
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const active = jobs.filter(j => j.status === 'active')
  const activeKey = active.map(j => j.id).sort().join(',')

  const refresh = async () => {
    const [m, q, s, c] = await Promise.all([
      supabase.from('machines').select('*').eq('is_active', true).order('code'),
      supabase.from('production_job_queue').select('*').order('position'),
      supabase.from('machine_label_settings').select('machine_id, enabled'),
      fetchContainerCounts(active.map(j => j.id))
    ])
    setMachines(((m.data ?? []) as (BoardMachine & { line?: 'is_pro' | 'bi' })[]).filter(m => machineLine(m) === IS_PRO_LINE))
    setQueueMissing(!!q.error)
    setQueue(q.error ? [] : (q.data ?? []) as ProductionJobQueueItem[])
    const on = new Set(((s.data ?? []) as { machine_id: string; enabled: boolean }[]).filter(x => x.enabled).map(x => x.machine_id))
    setLabelsOn(on)
    setCounts(c)
    // Pasek tylko tam, gdzie pojemniki są liczone (etykiety włączone na automacie).
    onProgress?.(Object.fromEntries(active.filter(j => on.has(j.machine_id)).map(j => [j.id, c[j.id] ?? 0])))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void refresh() }, [activeKey, refreshKey])
  useEffect(() => {
    const timer = window.setInterval(() => { void refresh() }, 30_000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])

  const act = async (fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setError('')
    setBusy(true)
    const { error: rpcError } = await fn()
    setBusy(false)
    if (rpcError) setError(rpcError.message)
    await refresh()
    if (!rpcError) onChanged()
  }

  const startNow = (item: ProductionJobQueueItem, running?: BoardJob) => {
    const msg = running
      ? `Zakończyć (zatwierdzić) zlecenie ${running.order_number} i uruchomić ${item.order_number}? To przezbrojenie automatu.`
      : `Uruchomić teraz zlecenie ${item.order_number}?`
    if (!window.confirm(msg)) return
    void act(() => supabase.rpc('production_job_queue_start', { p_id: item.id, p_close_previous: !!running }))
  }
  const remove = (item: ProductionJobQueueItem) => {
    if (!window.confirm(`Usunąć ${item.order_number} z kolejki?`)) return
    void act(() => supabase.rpc('production_job_queue_remove', { p_id: item.id }))
  }
  const move = (item: ProductionJobQueueItem, dir: -1 | 1) => void act(() => supabase.rpc('production_job_queue_move', { p_id: item.id, p_dir: dir }))

  const shown = machines.filter(m => m.jobs_by_manager || active.some(j => j.machine_id === m.id) || queue.some(q => q.machine_id === m.id))
  if (shown.length === 0) return null

  return (
    <section aria-label="Na produkcji teraz" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-white flex items-center gap-2"><Factory className="w-5 h-5" /> Na produkcji teraz</h2>
        {queueMissing && <span className="text-xs text-amber-300">Kolejka niedostępna — uruchom migrację 094.</span>}
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(320px,1fr))]">
        {shown.map(m => {
          const running = active.find(j => j.machine_id === m.id)
          const items = queue.filter(q => q.machine_id === m.id)
          return (
            <div key={m.id} className="card space-y-3" aria-label={`Automat ${m.name}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-white">{m.name}</div>
                {m.jobs_by_manager && <span className="text-[10px] uppercase tracking-wider text-cyan-300 border border-cyan-500/30 rounded-md px-1.5 py-0.5">od kierownika</span>}
              </div>

              {running ? (
                <div className="rounded-xl border border-navy-600 bg-navy-900/60 p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <button onClick={() => onOpenJob(running.id)} className="text-left">
                      <div className="font-mono font-bold text-white hover:text-brand">{running.order_number}</div>
                      <div className="text-xs text-navy-400">{running.assortment_name} · {one(running.operator)?.full_name ?? '—'}</div>
                    </button>
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-300">W trakcie</span>
                  </div>
                  {labelsOn.has(m.id)
                    ? <JobProgressBar used={counts[running.id] ?? 0} total={running.label_count} multiplier={running.multiplier} />
                    : <p className="text-xs text-navy-500">{running.label_count.toLocaleString('pl-PL')} etykiet · {running.calculated_qty.toLocaleString('pl-PL')} szt. Postęp widać, gdy na automacie są włączone etykiety.</p>}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-navy-700 p-3 text-sm text-navy-400">Brak trwającego zlecenia.</div>
              )}

              <div className="space-y-1.5">
                <div className="text-xs font-bold uppercase tracking-wider text-navy-400 flex items-center gap-1.5">
                  <ListOrdered className="w-3.5 h-3.5" /> Kolejka ({items.length})
                </div>
                {items.length === 0 && <p className="text-xs text-navy-500">Pusta — dodaj zlecenie przyciskiem „Nowe zlecenie na automat” → „Dodaj do kolejki”.</p>}
                {items.map((item, i) => (
                  <div key={item.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-navy-700 px-2.5 py-1.5 text-sm" aria-label={`Kolejka ${item.order_number}`}>
                    <span className="text-xs font-mono text-navy-500 w-4">{i + 1}.</span>
                    <div className="flex-1 min-w-[120px]">
                      <div className="font-mono text-white">{item.order_number}</div>
                      <div className="text-[11px] text-navy-400">
                        {item.assortment_name} · {item.label_count.toLocaleString('pl-PL')} et. · {calculateQty(item.label_count, multiplierOf(item.assortment_name)).toLocaleString('pl-PL')} szt.
                      </div>
                    </div>
                    <div className="flex items-center shrink-0 ml-auto">
                    <button aria-label="W górę" title="W górę" disabled={busy || i === 0} onClick={() => move(item, -1)} className="p-1 text-navy-400 hover:text-white disabled:opacity-30"><ArrowUp className="w-4 h-4" /></button>
                    <button aria-label="W dół" title="W dół" disabled={busy || i === items.length - 1} onClick={() => move(item, 1)} className="p-1 text-navy-400 hover:text-white disabled:opacity-30"><ArrowDown className="w-4 h-4" /></button>
                    <button aria-label="Uruchom teraz" title="Uruchom teraz" disabled={busy} onClick={() => startNow(item, running)} className="p-1 text-emerald-400 hover:text-emerald-300 disabled:opacity-30"><Play className="w-4 h-4" /></button>
                    <button aria-label="Usuń z kolejki" title="Usuń z kolejki" disabled={busy} onClick={() => remove(item)} className="p-1 text-red-400 hover:text-red-300 disabled:opacity-30"><X className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
