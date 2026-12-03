import { useEffect, useState } from 'react'
import { Printer } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatAssemblySeries, formatProductionDay } from '@/lib/productionJobs'
import type { MachineLabelSettings as Settings, ProductionLabelStatus } from '@/types/database'

type State =
  | { state: 'loading' }
  | { state: 'missing' }   // migracja 088 nie została uruchomiona
  | { state: 'ready'; settings: Settings | null; status: ProductionLabelStatus | null }

// Etykiety TSC / pojemniki włączane osobno na automacie: początkowy dzień produkcyjny i opcjonalna litera serii.
export default function MachineLabelSettings({ machineId, machineName }: { machineId: string; machineName: string }) {
  const [data, setData] = useState<State>({ state: 'loading' })
  const [enabled, setEnabled] = useState(false)
  const [prefix, setPrefix] = useState('')
  const [day, setDay] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')

  const load = async () => {
    const [settings, status] = await Promise.all([
      supabase.from('machine_label_settings').select('*').eq('machine_id', machineId).maybeSingle(),
      supabase.rpc('production_label_status', { p_machine: machineId })
    ])
    if (settings.error) { setData({ state: 'missing' }); return }
    const s = settings.data as Settings | null
    setData({ state: 'ready', settings: s, status: (Array.isArray(status.data) ? status.data[0] : status.data) ?? null })
    setEnabled(s?.enabled ?? false)
    setPrefix(s?.series_prefix ?? '')
    setDay(s?.current_day != null ? formatProductionDay(s.current_day) : '')
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [machineId])

  if (data.state === 'loading') return null
  if (data.state === 'missing') {
    return <p className="text-xs text-navy-500 border-t border-navy-800 pt-3">Etykiety TSC: uruchom migrację 088, aby włączać etykiety na automatach.</p>
  }

  const s = data.settings
  const dayNum = /^\d{1,4}$/.test(day.trim()) ? Number(day.trim()) : null
  const changed = enabled !== (s?.enabled ?? false) || prefix.trim().toUpperCase() !== (s?.series_prefix ?? '') || dayNum !== (s?.current_day ?? null)
  const nextContainer = dayNum !== null && dayNum === data.status?.current_day ? data.status.day_containers + 1 : 1
  const preview = dayNum && dayNum >= 1 ? formatAssemblySeries(prefix, dayNum, nextContainer) : null

  const save = async () => {
    setError('')
    setMsg('')
    if (enabled && (!dayNum || dayNum < 1)) { setError('Podaj początkowy dzień produkcyjny (XXX), np. 302.'); return }
    if (prefix.trim() && !/^[A-Za-z]$/.test(prefix.trim())) { setError('Litera automatu to jedna litera A–Z albo puste pole.'); return }
    if (enabled && !s?.enabled && !window.confirm(
      `Włączyć etykiety na automacie ${machineName}? Operator zobaczy panel „Pojemniki”, pierwsza seria: ${preview}.`)) return
    setBusy(true)
    const { error: rpcError } = await supabase.rpc('machine_label_settings_set', {
      p_machine: machineId, p_enabled: enabled, p_prefix: prefix.trim() || null, p_day: dayNum
    })
    setBusy(false)
    if (rpcError) { setError(rpcError.message); return }
    setMsg('Zapisano.')
    await load()
  }

  return (
    <div className="border-t border-navy-800 pt-3 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm font-bold text-white flex items-center gap-2"><Printer className="w-4 h-4" /> Etykiety TSC i pojemniki</div>
        <label className="flex items-center gap-2 text-sm text-navy-200 cursor-pointer">
          <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="w-4 h-4" />
          Włączone na tym automacie
        </label>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="label">Bieżący dzień produkcyjny (XXX)
          <input value={day} onChange={e => setDay(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric"
            placeholder="np. 302" className="input mt-1 font-mono" />
        </label>
        <label className="label">Litera automatu (opcjonalnie)
          <input value={prefix} onChange={e => setPrefix(e.target.value.replace(/[^A-Za-z]/g, '').slice(0, 1).toUpperCase())}
            placeholder="brak" className="input mt-1 font-mono" />
        </label>
        <div className="lg:col-span-2 text-xs text-navy-400 self-end pb-2 space-y-0.5">
          <div>Następna seria: <span className="font-mono text-emerald-300 text-sm">{preview ?? '—'}</span></div>
          <div>Ostatnio nadana: <span className="font-mono">{data.status?.last_series ?? '—'}</span></div>
        </div>
      </div>
      <p className="text-xs text-navy-500">
        Działa tylko, gdy w Panelu admina uruchomione jest „Drukowanie etykiet TSC”. Dzień produkcyjny zmienia się sam
        o 6:00 (pierwszy pojemnik po 6:00 dostaje kolejny numer dnia; zmiany I, II i III to jeden dzień). Tutaj możesz
        ustawić numer początkowy lub go poprawić — nie mniejszy niż ostatnio użyty.
        Bez litery seria ma postać XXXYY; jeśli etykiety będą na dwóch automatach, ustaw litery (np. A i B), inaczej serie się zderzą.
      </p>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {msg && <p className="text-sm text-emerald-300">{msg}</p>}
      {changed && (
        <button onClick={() => void save()} disabled={busy} className="btn-primary px-5 py-2 disabled:opacity-40">
          {busy ? 'Zapisywanie...' : 'Zapisz ustawienia etykiet'}
        </button>
      )}
    </div>
  )
}
