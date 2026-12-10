import { useEffect, useState } from 'react'
import { Printer, PackagePlus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatProductionDay } from '@/lib/productionJobs'
import {
  printJobLabels, loadLabelRotation, saveLabelRotation, LABEL_ROTATIONS,
  type LabelContainer, type LabelRotation
} from '@/lib/labelPrint'
import type { Machine, ProductionJob, ProductionJobComponent, ProductionJobContainer, ProductionLabelStatus, Shift } from '@/types/database'

function operatorOf(c: ProductionJobContainer): string | undefined {
  const p = c.operator
  return (Array.isArray(p) ? p[0]?.full_name : p?.full_name) ?? undefined
}

export function toLabelContainer(c: ProductionJobContainer, copy = false): LabelContainer {
  const shift = Array.isArray(c.shift) ? c.shift[0] : c.shift
  return { label_no: c.label_no, series_number: c.series_number, batches: c.batches, created_at: c.created_at, operatorName: operatorOf(c), shift_type: shift?.shift_type ?? null, copy }
}

/** Zapisuje w bazie ponowny wydruk (licznik). Brak migracji 088 nie blokuje wydruku. */
export async function markContainerReprinted(containerId: string): Promise<void> {
  await supabase.rpc('production_job_container_reprinted', { p_container: containerId })
}

export async function fetchJobContainers(jobId: string): Promise<ProductionJobContainer[]> {
  const { data, error } = await supabase.from('production_job_containers')
    .select('*, operator:profiles(full_name), shift:shifts(shift_type)').eq('job_id', jobId).order('label_no')
  if (error) throw new Error(error.message)
  return (data ?? []) as ProductionJobContainer[]
}

// Pojemnik = jedna etykieta zlecenia. Operator widzi bieżący dzień produkcyjny automatu i następną serię,
// jednym przyciskiem nadaje ją pojemnikowi i drukuje etykietę. Dzień zmienia się sam o 6:00 (migracja 091),
// poprawia go kierownik/admin. Duplikaty blokuje baza (migracja 088). Licznik „do końca zlecenia” maleje
// z każdym pojemnikiem (1 etykieta = przelicznik sztuk).
export default function ProductionContainers({ job, machine, components, operatorName, locked, shift, canReprintAll = false }: {
  job: ProductionJob
  machine: Pick<Machine, 'id' | 'code' | 'name'>
  components: ProductionJobComponent[]
  operatorName: string
  locked: boolean
  /** Bieżąca zmiana operatora - jej typ trafia na etykietę; ponownie drukować może tylko etykiety z tej zmiany. */
  shift?: Pick<Shift, 'shift_type' | 'started_at'> | null
  /** Kierownik/admin: ponowny wydruk etykiet z każdej zmiany (operator tylko ze swojej - migracja 092). */
  canReprintAll?: boolean
}) {
  const [containers, setContainers] = useState<ProductionJobContainer[]>([])
  const [status, setStatus] = useState<ProductionLabelStatus | null>(null)
  const [rotation, setRotation] = useState<LabelRotation>(loadLabelRotation)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  // Pojemnik nadany przed chwilą - pytamy, czy etykieta wyszła (okno druku mogło zostać anulowane).
  const [justPrinted, setJustPrinted] = useState<ProductionJobContainer | null>(null)

  const refresh = async () => {
    try {
      const [list, st] = await Promise.all([
        fetchJobContainers(job.id),
        supabase.rpc('production_label_status', { p_machine: machine.id })
      ])
      if (st.error) throw new Error(st.error.message)
      setContainers(list)
      setStatus((Array.isArray(st.data) ? st.data[0] : st.data) ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się pobrać pojemników.')
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void refresh() }, [job.id, machine.id])
  // Drugi tablet / drugi operator na zmianie też nadaje pojemniki - licznik odświeża się sam.
  useEffect(() => {
    if (locked) return
    const timer = window.setInterval(() => { void refresh() }, 30_000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, machine.id, locked])

  if (!status?.enabled || status.current_day == null) return null
  const day = status.current_day

  const labelJob = { ...job, machineName: machine.name, machineCode: machine.code, operatorName }
  const print = (c: ProductionJobContainer, copy: boolean) =>
    printJobLabels(labelJob, components, c.label_no, c.label_no, rotation, [toLabelContainer(c, copy)])

  const run = async (action: () => Promise<void>, fallback: string) => {
    setError('')
    setInfo('')
    setBusy(true)
    try { await action() } catch (e) { setError(e instanceof Error ? e.message : fallback) } finally { setBusy(false) }
  }

  const handleNew = () => run(async () => {
    const { data, error: rpcError } = await supabase.rpc('production_job_start_container', { p_job: job.id, p_day: day })
    if (rpcError) { await refresh(); throw new Error(rpcError.message) }
    const created = data as ProductionJobContainer
    await refresh()
    setInfo(`Pojemnik ${created.series_number} (etykieta ${created.label_no} / ${job.label_count}) — drukowanie etykiety.`)
    const fresh = { ...created, operator: { full_name: operatorName }, shift: { shift_type: shift?.shift_type ?? job.shift_type ?? '' } }
    setJustPrinted(fresh)
    await print(fresh, false)
  }, 'Nie udało się rozpocząć pojemnika.')

  // Etykieta nowego pojemnika nie wyszła (anulowane okno druku, zacięcie) - drukujemy ją jeszcze raz BEZ „KOPIA”,
  // bo pierwszej nie ma. Wydruk i tak jest liczony w bazie (licznik wydruków).
  const handleRetryFresh = (c: ProductionJobContainer) => void run(async () => {
    await markContainerReprinted(c.id)
    await print(c, false)
    setInfo(`Etykieta ${c.series_number} wysłana ponownie do drukarki.`)
  }, 'Nie udało się wydrukować.')

  const ownShift = (c: ProductionJobContainer) => !!shift && new Date(c.created_at).getTime() >= new Date(shift.started_at).getTime()

  const handleReprint = (c: ProductionJobContainer) => {
    if (!window.confirm(`Wydrukować ponownie etykietę ${c.series_number}? Wydruk będzie oznaczony „KOPIA” — zniszcz uszkodzoną etykietę.`)) return
    void run(async () => {
      const { error: rpcError } = await supabase.rpc('production_job_container_reprinted', { p_container: c.id })
      if (rpcError) throw new Error(rpcError.message)
      await print(c, true)
      await refresh()
    }, 'Nie udało się wydrukować.')
  }

  const missing = components.filter(c => !c.batch_number?.trim()).length
  const used = containers.length
  const full = used >= job.label_count
  const leftLabels = Math.max(0, job.label_count - used)
  const leftQty = leftLabels * job.multiplier
  const donePct = job.label_count > 0 ? Math.min(100, Math.round((used / job.label_count) * 100)) : 0

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-bold text-white flex items-center gap-2"><PackagePlus className="w-4 h-4" /> Pojemniki</h3>
        <span className="text-xs text-navy-400 font-mono">{used} / {job.label_count} etykiet</span>
      </div>

      <div className="rounded-xl border-2 border-brand/40 bg-brand/5 p-3 space-y-2" aria-label="Do końca zlecenia">
        <div className="text-xs font-bold tracking-wide text-navy-300">DO KOŃCA ZLECENIA</div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="font-mono text-3xl font-bold text-white">{leftLabels.toLocaleString('pl-PL')}</div>
            <div className="text-xs text-navy-400">etykiet (pojemników) z {job.label_count.toLocaleString('pl-PL')}</div>
          </div>
          <div>
            <div className="font-mono text-3xl font-bold text-brand">{leftQty.toLocaleString('pl-PL')}</div>
            <div className="text-xs text-navy-400">szt. z {(job.label_count * job.multiplier).toLocaleString('pl-PL')}</div>
          </div>
        </div>
        <div className="h-2 rounded-full bg-navy-800 overflow-hidden" role="progressbar" aria-valuenow={donePct} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-brand transition-all" style={{ width: `${donePct}%` }} />
        </div>
        <div className="text-xs text-navy-400">Wykonano {used.toLocaleString('pl-PL')} etyk. · {(used * job.multiplier).toLocaleString('pl-PL')} szt. ({donePct}%)</div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-navy-700 px-3 py-2">
          <div className="text-xs text-navy-400">Dzień produkcyjny</div>
          <div className="font-mono text-2xl font-bold text-white">{formatProductionDay(day)}</div>
          <div className="text-xs text-navy-500">{status.day_containers} pojemn. w tym dniu</div>
        </div>
        <div className="rounded-lg border border-navy-700 px-3 py-2">
          <div className="text-xs text-navy-400">Następna seria</div>
          <div className="font-mono text-2xl font-bold text-emerald-300">{status.next_series ?? '—'}</div>
          <div className="text-xs text-navy-500">ostatnia: <span className="font-mono">{status.last_series ?? '—'}</span></div>
        </div>
      </div>

      {!locked && !full && (
        <>
          <button onClick={() => void handleNew()} disabled={busy} className="btn-primary w-full py-3 disabled:opacity-40 flex items-center justify-center gap-2">
            <Printer className="w-4 h-4" /> {busy ? 'Proszę czekać...' : `Nowy pojemnik — seria ${status.next_series ?? ''} i drukuj`}
          </button>
          {missing > 0 && (
            <p className="text-xs text-amber-300">Brak serii dla {missing} z {components.length} półfabrykatów — w kodzie QR etykiety będą oznaczone „-”.</p>
          )}
        </>
      )}
      {full && !locked && <p className="text-sm text-amber-300">Wykorzystano wszystkie etykiety zlecenia. Jeśli potrzeba więcej, kierownik musi skorygować liczbę etykiet.</p>}

      <p className="text-xs text-navy-500">
        Dzień produkcyjny zmienia się sam o 6:00 — przy pierwszym pojemniku nowego dnia (zmiany I, II i III to jeden dzień).
        Numer dnia może poprawić kierownik.
      </p>

      {justPrinted && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2" aria-label="Potwierdzenie wydruku">
          <p className="text-sm text-amber-200">Czy etykieta <b className="font-mono">{justPrinted.series_number}</b> wydrukowała się poprawnie?</p>
          <div className="flex gap-2">
            <button onClick={() => setJustPrinted(null)} disabled={busy} className="btn-primary flex-1 py-2 disabled:opacity-40">Tak</button>
            <button onClick={() => handleRetryFresh(justPrinted)} disabled={busy} className="btn-secondary flex-1 py-2 disabled:opacity-40">Nie — drukuj jeszcze raz</button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {info && <p className="text-sm text-emerald-300">{info}</p>}

      {containers.length > 0 && (
        <details className="group rounded-lg border border-navy-700 px-3 py-2" aria-label="Wydrukowane etykiety">
          <summary className="cursor-pointer select-none list-none flex items-center justify-between text-sm text-navy-300">
            <span>Wydrukowane etykiety ({containers.length}) — ponowny wydruk</span>
            <span className="text-xs text-navy-400 group-open:hidden">pokaż</span>
            <span className="text-xs text-navy-400 hidden group-open:inline">ukryj</span>
          </summary>
        <div className="space-y-1.5 max-h-64 overflow-y-auto mt-2">
          {[...containers].reverse().map(c => (
            <div key={c.id} className="flex items-center justify-between gap-3 text-sm rounded-lg border border-navy-700 px-3 py-1.5">
              <span className="font-mono text-white">{c.series_number}</span>
              <span className="text-navy-400 text-xs">
                etyk. {c.label_no} · {new Date(c.created_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                {(c.reprint_count ?? 0) > 0 && <> · kopie: {c.reprint_count}</>}
              </span>
              {canReprintAll || ownShift(c)
                ? <button onClick={() => handleReprint(c)} disabled={busy} className="btn-secondary text-xs px-3 py-1 disabled:opacity-40">Drukuj ponownie</button>
                : <span className="text-xs text-navy-500" title="Ponowny wydruk etykiety z innej zmiany - tylko kierownik">inna zmiana</span>}
            </div>
          ))}
        </div>
        </details>
      )}

      <label className="label block text-xs">Obrót wydruku (zapamiętywany na tym komputerze)
        <select className="input mt-1" value={rotation} onChange={e => { const r = Number(e.target.value) as LabelRotation; setRotation(r); saveLabelRotation(r) }}>
          {LABEL_ROTATIONS.map(r => <option key={r} value={r}>{r === 0 ? 'Bez obrotu (standard)' : `Obrót o ${r}°`}</option>)}
        </select>
      </label>
    </div>
  )
}
