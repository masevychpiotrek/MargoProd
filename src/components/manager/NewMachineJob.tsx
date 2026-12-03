import { useEffect, useState } from 'react'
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
export default function NewMachineJob({ jobs, onCreated }: {
  jobs: Pick<ProductionJob, 'id' | 'order_number' | 'machine_id' | 'status' | 'assortment_name'>[]
  onCreated: (job: ProductionJob) => void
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
    void supabase.from('machines').select('id, name, code, jobs_by_manager').eq('is_active', true).order('code')
      .then(({ data }) => {
        const list = (data ?? []) as MachineOption[]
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

  const submit = async () => {
    setError('')
    setInfo('')
    const orderNumber = normalizeOrderNumber(order)
    if (!machineId) return setError('Wybierz automat.')
    if (!orderNumber) return setError('Wpisz numer zlecenia, np. Z/04/12/26.')
    if (!assortment) return setError('Wybierz asortyment.')
    if (!qty) return setError('Wpisz liczbę etykiet większą od zera.')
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
      <button onClick={() => void submit()} disabled={busy} className="btn-primary w-full py-3 disabled:opacity-40">
        {busy ? 'Dodawanie...' : running ? 'Zakończ poprzednie i dodaj zlecenie' : 'Dodaj zlecenie'}
      </button>
    </div>
  )
}
