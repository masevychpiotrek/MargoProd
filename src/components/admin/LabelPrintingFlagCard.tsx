import { useEffect, useState } from 'react'
import { Printer } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'

type Status =
  | { state: 'loading' }
  | { state: 'missing' }   // migracja 087 nie została uruchomiona
  | { state: 'ready'; enabled: boolean; updatedAt: string | null; containersReady: boolean }

// Przycisk admina „Uruchom drukowanie etykiet”. Dopóki jest wyłączony, panel „Pojemniki” u operatora i przycisk
// drukowania u kierownika nie istnieją w aplikacji.
export default function LabelPrintingFlagCard() {
  const [status, setStatus] = useState<Status>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async () => {
    const [flag, containers] = await Promise.all([
      supabase.from('app_feature_flags').select('enabled, updated_at').eq('key', 'label_printing').maybeSingle(),
      supabase.from('production_job_containers').select('id', { head: true, count: 'exact' }).limit(1)
    ])
    if (flag.error || !flag.data) { setStatus({ state: 'missing' }); return }
    setStatus({ state: 'ready', enabled: flag.data.enabled, updatedAt: flag.data.updated_at, containersReady: !containers.error })
  }
  useEffect(() => { void load() }, [])

  const toggle = async (enabled: boolean) => {
    const question = enabled
      ? 'Uruchomić drukowanie etykiet TSC? Operatorzy Automatu 3 i 4 zobaczą panel „Pojemniki” (nadawanie serii A-XXXYY i druk), kierownicy przycisk „Drukuj etykiety”.'
      : 'Wyłączyć drukowanie etykiet? Panel „Pojemniki” i przycisk drukowania znikną. Nadane serie pojemników zostają w bazie.'
    if (!window.confirm(question)) return
    setBusy(true)
    setError('')
    const { error: rpcError } = await supabase.rpc('app_feature_flag_set', { p_key: 'label_printing', p_enabled: enabled })
    if (rpcError) setError(rpcError.message)
    await load()
    setBusy(false)
  }

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title flex items-center gap-2"><Printer className="w-4 h-4" /> Drukowanie etykiet TSC</div>
          <div className="card-sub">pojemniki z serią A-XXXYY i etykiety FPS/PD/07-13.01</div>
        </div>
        {status.state === 'ready' && (
          <span className={cn('rounded-full px-3 py-1 text-xs font-bold',
            status.enabled ? 'bg-green-500/15 text-green-400' : 'bg-navy-700 text-navy-300')}>
            {status.enabled ? 'WŁĄCZONE' : 'WYŁĄCZONE'}
          </span>
        )}
      </div>

      {status.state === 'loading' && <p className="text-sm text-navy-500">Sprawdzanie...</p>}
      {status.state === 'missing' && (
        <p className="text-sm text-amber-300">Brak przełącznika w bazie — uruchom migrację 087. Do tego czasu drukowanie jest wyłączone.</p>
      )}
      {status.state === 'ready' && (
        <div className="space-y-3">
          <p className="text-sm text-navy-300">
            {status.enabled
              ? 'Operatorzy widzą panel „Pojemniki”, kierownicy przycisk „Drukuj etykiety (TSC)”.'
              : 'Funkcja jest ukryta dla wszystkich. Włącz ją dopiero, gdy drukarki TSC na stanowiskach są skonfigurowane (papier 100 × 80 mm).'}
            {status.updatedAt && <span className="text-navy-500"> Ostatnia zmiana: {new Date(status.updatedAt).toLocaleString('pl-PL')}.</span>}
          </p>
          {!status.containersReady && (
            <p className="text-sm text-amber-300">Brak tabeli pojemników — przed włączeniem uruchom migracje 085 i 086.</p>
          )}
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          {status.enabled ? (
            <button onClick={() => toggle(false)} disabled={busy} className="btn-secondary w-full py-3 disabled:opacity-40">
              {busy ? 'Zapisywanie...' : 'Wyłącz drukowanie'}
            </button>
          ) : (
            <button onClick={() => toggle(true)} disabled={busy || !status.containersReady} className="btn-primary w-full py-3 disabled:opacity-40">
              {busy ? 'Zapisywanie...' : 'Uruchom drukowanie'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
