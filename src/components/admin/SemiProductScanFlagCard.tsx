import { useEffect, useState } from 'react'
import { ScanLine } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'

type Status =
  | { state: 'loading' }
  | { state: 'missing' }   // migracja 099 nie została uruchomiona
  | { state: 'ready'; enabled: boolean; updatedAt: string | null }

// Główny przełącznik skanowania półfabrykatów z etykietą miejsca (migracja 099). Dopóki jest wyłączony, ekran
// zlecenia działa jak dotąd na wszystkich automatach.
export default function SemiProductScanFlagCard() {
  const [status, setStatus] = useState<Status>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async () => {
    const [flag, scans] = await Promise.all([
      supabase.from('app_feature_flags').select('enabled, updated_at').eq('key', 'semi_product_scanning').maybeSingle(),
      supabase.from('production_job_scans').select('id', { head: true, count: 'exact' }).limit(1)
    ])
    if (flag.error || !flag.data || scans.error) { setStatus({ state: 'missing' }); return }
    setStatus({ state: 'ready', enabled: flag.data.enabled, updatedAt: flag.data.updated_at })
  }
  useEffect(() => { void load() }, [])

  const toggle = async (enabled: boolean) => {
    const question = enabled
      ? 'Uruchomić skanowanie półfabrykatów? Zadziała tylko na automatach, na których włączysz je w Konfiguracji maszyn.'
      : 'Wyłączyć skanowanie półfabrykatów? Operatorzy wrócą do dotychczasowego wpisywania. Zapisane skany zostają w bazie.'
    if (!window.confirm(question)) return
    setBusy(true)
    setError('')
    const { error: rpcError } = await supabase.rpc('app_feature_flag_set', { p_key: 'semi_product_scanning', p_enabled: enabled })
    if (rpcError) setError(rpcError.message)
    await load()
    setBusy(false)
  }

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title flex items-center gap-2"><ScanLine className="w-4 h-4" /> Skanowanie półfabrykatów (poka-yoke)</div>
          <div className="card-sub">główny przełącznik — automaty i etykiety miejsc w Konfiguracji maszyn</div>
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
        <p className="text-sm text-amber-300">Brak tabel skanowania w bazie — uruchom migrację 099. Do tego czasu skanowanie jest wyłączone.</p>
      )}
      {status.state === 'ready' && (
        <div className="space-y-3">
          <p className="text-sm text-navy-300">
            {status.enabled
              ? 'Operator skanuje etykietę miejsca, potem serię półfabrykatu; po powrocie do stanowiska sprawdza listę skanów. Działa na automatach włączonych w Konfiguracji maszyn.'
              : 'Funkcja jest ukryta dla wszystkich. Przed włączeniem wydrukuj i naklej etykiety miejsc 65 × 50 mm (Konfiguracja maszyn).'}
            {status.updatedAt && <span className="text-navy-500"> Ostatnia zmiana: {new Date(status.updatedAt).toLocaleString('pl-PL')}.</span>}
          </p>
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          {status.enabled ? (
            <button onClick={() => toggle(false)} disabled={busy} className="btn-secondary w-full py-3 disabled:opacity-40">
              {busy ? 'Zapisywanie...' : 'Wyłącz skanowanie'}
            </button>
          ) : (
            <button onClick={() => toggle(true)} disabled={busy} className="btn-primary w-full py-3 disabled:opacity-40">
              {busy ? 'Zapisywanie...' : 'Uruchom skanowanie'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
