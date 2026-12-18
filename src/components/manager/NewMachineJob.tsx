import { useEffect, useState } from 'react'
import { IS_PRO_LINE, machineLine } from '@/lib/productionLines'
import { Plus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { ASSORTMENTS, calculateQty } from '@/lib/productionJobs'
import type { Machine, ProductionJob } from '@/types/database'

type MachineOption = Pick<Machine, 'id' | 'name' | 'code' | 'jobs_by_manager'>

/** Normalizuje wpis kierownika do Z/numer/MM/RR (przyjmuje też „04/12/26” albo wklejone „Z/04/12/26”). */
export function normalizeOrderNumber(value: string): string | null {
  const m = /^(?:Z\s*\/\s*)?(\d+)\s*\/\s*(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/i.exec(value.trim())
  return m ? `Z/${m[1]}/${m[2]}/${m[3]}` : null
}

// Kierownik dodaje zlecenie na automat (migracja 090, production_job_create). Na automatach z włączonym
// „Zlecenia zakłada tylko kierownik” to jedyny sposób rozpoczęcia zlecenia; operator wpisuje do niego serie.
export default function NewMachineJob({ jobs, onCreated, onQueued }: {
  jobs: Pick<ProductionJob, 'id' | 'order_number' | 'machine_id' | 'status' | 'assortment_name'>[]
  onCreated: (job: ProductionJob) => void
  /** Zlecenie dodane do kolejki automatu (migracja 094) - bez przycisku, gdy kolejka nie jest używana. */
  onQueued?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [machines, setMachines] = useState<MachineOption[]>([])
  const [machineId, setMachineId] = useState('')
  const [order, setOrder] = useState('')
  const [assortmentName, setAssortmentName] = useState('')
  const [labels, setLabels] = useState('')
  const [closePrevious, setClosePrevious] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  useEffect(() => {
    if (!open || machines.length) return
    void supabase.from('machines').select('*').eq('is_active', true).order('code')
      .then(({ data }) => {
        // Zlecenia i etykiety są tylko na IS PRO (Bezpieczna Igła bez składników).
        const list = ((data ?? []) as (MachineOption & { line?: 'is_pro' | 'bi' })[]).filter(m => machineLine(m) === IS_PRO_LINE)
        setMachines(list)
        setMachineId(prev => prev || (list.find(m => m.jobs_by_manager) ?? list[0])?.id || '')
      })
  }, [open, machines.length])

  const running = jobs.find(j => j.machine_id === machineId && j.status === 'active')
  const assortment = ASSORTMENTS.find(a => a.name === assortmentName)
  const count = Number(labels)
  const qty = assortment && Number.isInteger(count) && count > 0 ? calculateQty(count, assortment.multiplier) : 0
  const machine = machines.find(m => m.id === machineId)

  const reset = () => { setOrder(''); setAssortmentName(''); setLabels(''); setClosePrevious(false); setError('') }

  const validate = (): string | null => {
    setError('')
    setInfo('')
    const orderNumber = normalizeOrderNumber(order)
    if (!machineId) { setError('Wybierz automat.'); return null }
    if (!orderNumber) { setError('Wpisz numer zlecenia, np. Z/04/12/26.'); return null }
    if (!assortment) { setError('Wybierz asortyment.'); return null }
    if (!qty) { setError('Wpisz liczbę etykiet większą od zera.'); return null }
    return orderNumber
  }

  const queueJob = async () => {
    const orderNumber = validate()
    if (!orderNumber || !assortment) return
    setBusy(true)
    const { error: rpcError } = await supabase.rpc('production_job_queue_add', {
      p_machine: machineId, p_order: orderNumber, p_assortment: assortment.name, p_labels: count
    })
    setBusy(false)
    if (rpcError) {
      setError(rpcError.message.includes('production_job_queue_add') ? 'Brak kolejki w bazie — uruchom migrację 094.' : rpcError.message)
      return
    }
    setInfo(`Zlecenie ${orderNumber} dodane do kolejki ${machine?.name ?? 'automatu'}.`)
    reset()
    setOpen(false)
    onQueued?.()
  }

  const submit = async () => {
    const orderNumber = validate()
    if (!orderNumber || !assortment) return
    if (running && !closePrevious) return setError(`Na automacie trwa zlecenie ${running.order_number}. Zaznacz jego zakończenie albo wybierz inny automat.`)
    setBusy(true)
    const { data, error: rpcError } = await supabase.rpc('production_job_create', {
      p_machine: machineId, p_order: orderNumber, p_assortment: assortment.name, p_labels: count, p_close_previous: closePrevious
    })
    setBusy(false)
    if (rpcError) {
      setError(rpcError.message.includes('production_job_create') ? 'Brak funkcji w bazie — uruchom migrację 090.' : rpcError.message)
      return
    }
    setInfo(`Zlecenie ${orderNumber} dodane na ${machine?.name ?? 'automat'}${running ? ` (zakończono ${running.order_number})` : ''}. Operator zobaczy je po odświeżeniu ekranu zlecenia.`)
    reset()
    setOpen(false)
    onCreated(data as ProductionJob)
  }

  if (!open) {
    return (
      <div className="space-y-2">
        <button onClick={() => { setOpen(true); setInfo('') }} className="btn-primary flex items-center gap-2 px-4 py-2.5">
          <Plus className="w-4 h-4" /> Nowe zlecenie na automat
        </button>
        {info && <p className="text-sm text-emerald-300">{info}</p>}
      </div>
    )
  }

  return (
    <div className="card space-y-4 max-w-2xl">
      <div className="flex items-center justify-between">
        <div>
          <div className="card-title">Nowe zlecenie na automat</div>
          <div className="card-sub">operator wpisuje do niego serie półfabrykatów</div>
        </div>
        <button onClick={() => { setOpen(false); reset() }} className="text-sm text-navy-400 hover:text-white">Zamknij</button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="label">Automat
          <select value={machineId} onChange={e => { setMachineId(e.target.value); setClosePrevious(false) }} className="input mt-1">
            {machines.map(m => <option key={m.id} value={m.id}>{m.name}{m.jobs_by_manager ? ' — zlecenia od kierownika' : ''}</option>)}
          </select>
        </label>
        <label className="label">Numer zlecenia
          <div className="flex items-center gap-1.5 mt-1">
            <span className="font-mono text-navy-400 text-sm">Z /</span>
            <input value={order} onChange={e => setOrder(e.target.value.replace(/^\s*z\s*\/\s*/i, ''))} placeholder="04/12/26"
              inputMode="numeric" className="input font-mono flex-1" />
          </div>
        </label>
        <label className="label">Asortyment
          <select value={assortmentName} onChange={e => setAssortmentName(e.target.value)} className="input mt-1">
            <option value="">Wybierz asortyment...</option>
            {ASSORTMENTS.map(a => <option key={a.name} value={a.name}>{a.name}</option>)}
          </select>
        </label>
        <label className="label">Liczba etykiet
          <input type="number" min={1} value={labels} onChange={e => setLabels(e.target.value)} placeholder="np. 200" className="input mt-1 font-mono" />
        </label>
      </div>

      {qty > 0 && (
        <div className="rounded-xl bg-navy-900 border border-navy-700 p-3 text-sm">
          <span className="text-navy-400">Przelicznik: </span><span className="font-mono text-white font-bold">{assortment!.multiplier}</span>
          <span className="text-navy-400"> · Ilość sztuk: </span><span className="font-mono text-brand font-bold">{qty.toLocaleString('pl-PL')}</span>
        </div>
      )}

      {running && (
        <label className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 cursor-pointer">
          <input type="checkbox" checked={closePrevious} onChange={e => setClosePrevious(e.target.checked)} className="w-4 h-4 mt-0.5" />
          <span className="text-sm text-amber-200">
            Na {machine?.name} trwa zlecenie <b className="font-mono">{running.order_number}</b> ({running.assortment_name}).
            Zakończ je (zatwierdź) i przezbrój automat na nowe zlecenie.
          </span>
        </label>
      )}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="flex flex-col sm:flex-row gap-2">
        <button onClick={() => void submit()} disabled={busy} className="btn-primary flex-1 py-3 disabled:opacity-40">
          {busy ? 'Dodawanie...' : running ? 'Zakończ poprzednie i dodaj zlecenie' : 'Dodaj zlecenie'}
        </button>
        {onQueued && (
          <button onClick={() => void queueJob()} disabled={busy} className="btn-secondary flex-1 py-3 disabled:opacity-40">
            Dodaj do kolejki{running ? ` (po ${running.order_number})` : ''}
          </button>
        )}
      </div>
    </div>
  )
}
