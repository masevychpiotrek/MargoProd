import { useEffect, useState } from 'react'
import { Printer, PackagePlus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { assemblySeriesLetter, formatProductionDay, productionDayError } from '@/lib/productionJobs'
import {
  printJobLabels, loadLabelRotation, saveLabelRotation, LABEL_ROTATIONS,
  type LabelContainer, type LabelRotation
} from '@/lib/labelPrint'
import type { Machine, ProductionJob, ProductionJobComponent, ProductionJobContainer } from '@/types/database'

function operatorOf(c: ProductionJobContainer): string | undefined {
  const p = c.operator
  return (Array.isArray(p) ? p[0]?.full_name : p?.full_name) ?? undefined
}

export function toLabelContainer(c: ProductionJobContainer): LabelContainer {
  return { label_no: c.label_no, series_number: c.series_number, batches: c.batches, created_at: c.created_at, operatorName: operatorOf(c) }
}

export async function fetchJobContainers(jobId: string): Promise<ProductionJobContainer[]> {
  const { data, error } = await supabase.from('production_job_containers')
    .select('*, operator:profiles(full_name)').eq('job_id', jobId).order('label_no')
  if (error) throw new Error(error.message)
  return (data ?? []) as ProductionJobContainer[]
}

// Pojemnik = jedna etykieta zlecenia. Operator przy starcie napełniania nadaje mu serię montażową Z-XXXYY
// (instrukcja 5.3.3) i od razu drukuje jego etykietę na drukarce TSC.
export default function ProductionContainers({ job, machine, components, operatorName, locked }: {
  job: ProductionJob
  machine: Pick<Machine, 'id' | 'code' | 'name'>
  components: ProductionJobComponent[]
  operatorName: string
  locked: boolean
}) {
  const letter = assemblySeriesLetter(machine.code)
  const [containers, setContainers] = useState<ProductionJobContainer[]>([])
  const [lastDay, setLastDay] = useState<{ production_day: number; series_number: string } | null>(null)
  const [day, setDay] = useState('')
  const [rotation, setRotation] = useState<LabelRotation>(loadLabelRotation)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const refresh = async () => {
    try {
      const [list, last] = await Promise.all([
        fetchJobContainers(job.id),
        supabase.rpc('production_container_last', { p_machine_id: machine.id })
      ])
      setContainers(list)
      const row = Array.isArray(last.data) ? last.data[0] : null
      setLastDay(row ? { production_day: row.production_day, series_number: row.series_number } : null)
      setDay(prev => prev || (row ? formatProductionDay(row.production_day) : ''))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się pobrać pojemników.')
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void refresh() }, [job.id, machine.id])

  if (!letter) return null

  const labelJob = { ...job, machineName: machine.name, operatorName }
  const print = (c: ProductionJobContainer) =>
    printJobLabels(labelJob, components, c.label_no, c.label_no, rotation, [toLabelContainer(c)])

  const handleNew = async () => {
    setError('')
    setInfo('')
    const dayError = productionDayError(day, lastDay?.production_day ?? null)
    if (dayError) { setError(dayError); return }
    setBusy(true)
    try {
      const { data, error: rpcError } = await supabase.rpc('production_job_start_container', { p_job: job.id, p_day: Number(day.trim()) })
      if (rpcError) throw new Error(rpcError.message)
      const created = data as ProductionJobContainer
      await refresh()
      setInfo(`Pojemnik ${created.series_number} (etykieta ${created.label_no} / ${job.label_count}) — drukowanie etykiety.`)
      await print({ ...created, operator: { full_name: operatorName } })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się rozpocząć pojemnika.')
    } finally {
      setBusy(false)
    }
  }

  const missing = components.filter(c => !c.batch_number?.trim()).length
  const used = containers.length
  const full = used >= job.label_count

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-bold text-white flex items-center gap-2"><PackagePlus className="w-4 h-4" /> Pojemniki</h3>
        <span className="text-xs text-navy-400 font-mono">{used} / {job.label_count} etykiet</span>
      </div>

      {!locked && !full && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="label">Dzień produkcyjny (XXX)
              <div className="flex items-center gap-1.5 mt-1">
                <span className="font-mono text-navy-400 text-sm">{letter} -</span>
                <input value={day} onChange={e => setDay(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="XXX" inputMode="numeric" className="input font-mono w-20 text-center" />
                <span className="font-mono text-navy-500 text-sm">YY</span>
              </div>
            </label>
            <button onClick={handleNew} disabled={busy} className="btn-primary flex-1 min-w-[14rem] py-3 disabled:opacity-40 flex items-center justify-center gap-2">
              <Printer className="w-4 h-4" /> {busy ? 'Nadawanie serii...' : 'Nowy pojemnik — nadaj serię i drukuj'}
            </button>
          </div>
          <p className="text-xs text-navy-500">
            {lastDay
              ? <>Ostatnio na tym automacie: dzień <span className="font-mono text-navy-300">{formatProductionDay(lastDay.production_day)}</span>, seria <span className="font-mono text-navy-300">{lastDay.series_number}</span>. Na nowy dzień produkcyjny wpisz kolejny numer — ten sam obowiązuje dla zmian I, II i III.</>
              : <>Wpisz numer dnia produkcyjnego automatu. Ten sam numer obowiązuje dla zmian I, II i III danego dnia.</>}
            {' '}Numer pojemnika YY nadaje system.
          </p>
          {missing > 0 && (
            <p className="text-xs text-amber-300">Brak serii dla {missing} z {components.length} półfabrykatów — w kodzie QR etykiety będą oznaczone „-”.</p>
          )}
        </>
      )}
      {full && !locked && <p className="text-sm text-amber-300">Wykorzystano wszystkie etykiety zlecenia. Jeśli potrzeba więcej, kierownik musi skorygować liczbę etykiet.</p>}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {info && <p className="text-sm text-emerald-300">{info}</p>}

      {containers.length > 0 && (
        <div className="space-y-1.5 max-h-64 overflow-y-auto">
          {[...containers].reverse().map(c => (
            <div key={c.id} className="flex items-center justify-between gap-3 text-sm rounded-lg border border-navy-700 px-3 py-1.5">
              <span className="font-mono text-white">{c.series_number}</span>
              <span className="text-navy-400 text-xs">etyk. {c.label_no} · {new Date(c.created_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              <button onClick={() => void print(c).catch(e => setError(e instanceof Error ? e.message : 'Nie udało się wydrukować.'))}
                className="btn-secondary text-xs px-3 py-1">Drukuj ponownie</button>
            </div>
          ))}
        </div>
      )}

      <label className="label block text-xs">Obrót wydruku (zapamiętywany na tym komputerze)
        <select className="input mt-1" value={rotation} onChange={e => { const r = Number(e.target.value) as LabelRotation; setRotation(r); saveLabelRotation(r) }}>
          {LABEL_ROTATIONS.map(r => <option key={r} value={r}>{r === 0 ? 'Bez obrotu (standard)' : `Obrót o ${r}°`}</option>)}
        </select>
      </label>
    </div>
  )
}
