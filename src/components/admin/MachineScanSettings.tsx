import { useEffect, useState } from 'react'
import { Printer, ScanLine } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { LABEL_ROTATIONS, loadLabelRotation, saveLabelRotation, type LabelRotation } from '@/lib/labelPrint'
import { SCANNED_SLOTS, SCAN_SLOTS, scanSlotName, slotCode } from '@/lib/semiProductScan'
import { printSlotLabels, type SlotLabelCodeType } from '@/lib/slotLabelPrint'

type State = { state: 'loading' } | { state: 'missing' } | { state: 'ready'; enabled: boolean }

// Skanowanie półfabrykatów na automacie (migracja 099) + wydruk etykiet miejsc 65 x 50 mm.
export default function MachineScanSettings({ machineId, machineName, machineCode }: {
  machineId: string
  machineName: string
  machineCode: string
}) {
  const [data, setData] = useState<State>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [slot, setSlot] = useState('all')
  const [rotation, setRotation] = useState<LabelRotation>(() => loadLabelRotation())
  const [codeType, setCodeType] = useState<SlotLabelCodeType>('qr')

  const load = async () => {
    const { data: row, error: readError } = await supabase.from('machine_scan_settings').select('enabled').eq('machine_id', machineId).maybeSingle()
    if (readError) { setData({ state: 'missing' }); return }
    setData({ state: 'ready', enabled: row?.enabled === true })
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [machineId])

  if (data.state === 'loading') return null
  if (data.state === 'missing') {
    return <p className="text-xs text-navy-500 border-t border-navy-800 pt-3">Skanowanie półfabrykatów: uruchom migrację 099, aby włączać je na automatach.</p>
  }

  const toggle = async (enabled: boolean) => {
    if (!window.confirm(enabled
      ? `Włączyć skanowanie półfabrykatów na automacie ${machineName}? Sprawdź wcześniej, czy etykiety miejsc są naklejone.`
      : `Wyłączyć skanowanie półfabrykatów na automacie ${machineName}? Operator wróci do dotychczasowego wpisywania.`)) return
    setBusy(true)
    setError('')
    const { error: rpcError } = await supabase.rpc('machine_scan_settings_set', { p_machine: machineId, p_enabled: enabled })
    setBusy(false)
    if (rpcError) { setError(rpcError.message); return }
    await load()
  }

  const print = async () => {
    setError('')
    try {
      saveLabelRotation(rotation)
      await printSlotLabels(machineCode, machineName, rotation, slot === 'all' ? undefined : SCAN_SLOTS.filter(s => String(s.slot) === slot), codeType)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Nie udało się otworzyć wydruku.')
    }
  }

  const codeOk = /^[A-Za-z0-9]{1,8}$/.test(machineCode.trim())

  return (
    <div className="border-t border-navy-800 pt-3 space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="text-sm font-bold text-white flex items-center gap-2"><ScanLine className="w-4 h-4" /> Skanowanie półfabrykatów (poka-yoke)</div>
        <label className="flex items-center gap-2 text-sm text-navy-200 cursor-pointer">
          <input type="checkbox" checked={data.enabled} disabled={busy || !codeOk} onChange={e => void toggle(e.target.checked)} className="w-4 h-4" />
          Włączone na tym automacie
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="label">Etykiety miejsc 65 × 50 mm
          <select value={slot} onChange={e => setSlot(e.target.value)} className="input mt-1">
            <option value="all">Wszystkie skanowane ({SCANNED_SLOTS.length} szt.)</option>
            {SCAN_SLOTS.map(s => <option key={s.slot} value={String(s.slot)}>{String(s.slot).padStart(2, '0')} · {scanSlotName(s.slot)}{s.manual ? ' (na razie wpis ręczny)' : ''}</option>)}
          </select>
        </label>
        <label className="label">Kod na etykiecie
          <select value={codeType} onChange={e => setCodeType(e.target.value as SlotLabelCodeType)} className="input mt-1">
            <option value="qr">QR (zalecany — aparat czyta pod każdym kątem)</option>
            <option value="barcode">Kreskowy (czytnik tylko 1D)</option>
          </select>
        </label>
        <label className="label">Obrót wydruku
          <select value={rotation} onChange={e => setRotation(Number(e.target.value) as LabelRotation)} className="input mt-1">
            {LABEL_ROTATIONS.map(r => <option key={r} value={r}>{r}°</option>)}
          </select>
        </label>
        <button onClick={() => void print()} disabled={!codeOk} className="btn-secondary flex items-center gap-2 px-4 py-2 disabled:opacity-40">
          <Printer size={16} /> Drukuj etykiety miejsc
        </button>
      </div>
      <p className="text-xs text-navy-500">
        {codeOk
          ? <>Kody: <span className="font-mono">{slotCode(machineCode, 1)}</span> … <span className="font-mono">{slotCode(machineCode, SCAN_SLOTS.length)}</span>. </>
          : 'Automat nie ma kodu (np. A3) — bez niego nie da się wydrukować etykiet ani włączyć skanowania. '}
        Działa tylko, gdy w Panelu admina uruchomione jest „Skanowanie półfabrykatów”. W sterowniku TSC ustaw papier 65 × 50 mm i skalę 100 %.
        Etykiety drukujesz raz — zalaminuj je i naklej przy miejscach; uszkodzoną wydrukuj ponownie pojedynczo.
        Taśma zabezpieczająca, filtr powietrza, filtr płynu i rozpuszczalnik są na razie wpisywane ręcznie — „Wszystkie” ich nie drukuje.
      </p>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </div>
  )
}
