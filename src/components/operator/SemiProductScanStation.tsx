import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Camera, CheckCircle2, ScanLine } from 'lucide-react'
import DrenBarcodeScanner from '@/components/DrenBarcodeScanner'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import {
  ScanBurstDetector, SLOT_ARM_TIMEOUT_MS, isEditableTarget, reduceScan, scanResultText, scanSlotName,
  type ArmedSlot, type ScanResult
} from '@/lib/semiProductScan'
import type { ProductionJobScan } from '@/types/database'

// Skanowanie półfabrykatów z etykietą miejsca (poka-yoke, migracja 099).
// Czytnik działa jak klawiatura: nasłuch obejmuje całą stronę, operator nie musi klikać w pole. Skany są zapisywane
// w bazie od razu; operator po powrocie do stanowiska przegląda listę „Skany do sprawdzenia” i potwierdza ją.
// Na tablecie (dreny) to samo robi aparat w trybie ciągłym.

type Source = 'scanner' | 'camera'
/** Skan, który nie dotarł do bazy (np. brak sieci) - widoczny tylko na tym urządzeniu do czasu potwierdzenia. */
interface LocalFailure { id: string; at: string; value: string; message: string }
type Feedback =
  | { kind: 'armed'; slot: number }
  | { kind: 'result'; scan: ProductionJobScan }
  | { kind: 'failure'; message: string }

let audio: AudioContext | null = null
function beep(kind: 'arm' | 'ok' | 'error') {
  try {
    audio ??= new AudioContext()
    const tones = kind === 'error' ? [220, 180] : kind === 'ok' ? [880, 1320] : [660]
    tones.forEach((freq, i) => {
      const osc = audio!.createOscillator()
      const gain = audio!.createGain()
      osc.frequency.value = freq
      osc.type = kind === 'error' ? 'square' : 'sine'
      gain.gain.value = 0.08
      osc.connect(gain).connect(audio!.destination)
      const start = audio!.currentTime + i * 0.13
      osc.start(start)
      osc.stop(start + (kind === 'error' ? 0.25 : 0.11))
    })
  } catch { /* brak dźwięku nie blokuje skanowania */ }
}

/** Nazwa miejsca skanu; przy obcej / nieznanej etykiecie miejsca - jej kod. */
const placeName = (scan: Pick<ProductionJobScan, 'slot' | 'slot_code'>) =>
  scan.slot == null && scan.slot_code ? `🏷️ ${scan.slot_code}` : scanSlotName(scan.slot)
const time = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
// Kolor + emotka wyniku - operator po powrocie od razu widzi, co się zapisało, a co nie.
const RESULT_LOOK: Record<ScanResult, { emoji: string; text: string; box: string; bar: string }> = {
  saved: { emoji: '✅', text: 'text-green-300', box: 'border-green-500/50 bg-green-500/10', bar: 'border-l-green-400' },
  exchanged: { emoji: '🔄', text: 'text-amber-300', box: 'border-amber-500/50 bg-amber-500/10', bar: 'border-l-amber-400' },
  unchanged: { emoji: '➖', text: 'text-sky-300', box: 'border-sky-500/40 bg-sky-500/10', bar: 'border-l-sky-400' },
  error: { emoji: '❌', text: 'text-red-300', box: 'border-red-500/50 bg-red-500/10', bar: 'border-l-red-500' }
}

export default function SemiProductScanStation({ machineId, machineCode, onSaved, onPendingComponents }: {
  machineId: string
  machineCode: string
  /** Seria zapisana albo wymieniona - odśwież zlecenie. */
  onSaved: () => void
  /** Pozycje zlecenia z niepotwierdzonymi skanami (do podświetlenia na liście). */
  onPendingComponents: (ids: Set<string>) => void
}) {
  const [armed, setArmed] = useState<ArmedSlot | null>(null)
  const armedRef = useRef<ArmedSlot | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [pending, setPending] = useState<ProductionJobScan[]>([])
  const [failures, setFailures] = useState<LocalFailure[]>([])
  const [loadError, setLoadError] = useState('')
  const [acking, setAcking] = useState(false)
  const [camera, setCamera] = useState(false)
  const [windowFocused, setWindowFocused] = useState(() => document.hasFocus())
  const [now, setNow] = useState(() => Date.now())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const props = useRef({ machineId, machineCode, onSaved, onPendingComponents })
  props.current = { machineId, machineCode, onSaved, onPendingComponents }

  const loadPending = useCallback(async () => {
    const { data, error } = await supabase.from('production_job_scans').select('*')
      .eq('machine_id', props.current.machineId).is('acknowledged_at', null)
      .order('scanned_at', { ascending: false }).limit(100)
    if (error) { setLoadError(`Nie udało się wczytać skanów: ${error.message}`); return }
    setLoadError('')
    setPending((data ?? []) as ProductionJobScan[])
  }, [])

  useEffect(() => {
    void loadPending()
    // Drugie urządzenie (np. tablet przy drenach) też skanuje - lista odświeża się sama.
    const timer = window.setInterval(() => { void loadPending() }, 15_000)
    return () => window.clearInterval(timer)
  }, [machineId, loadPending])

  useEffect(() => {
    props.current.onPendingComponents(new Set(pending.filter(s => s.component_id && s.result !== 'error').map(s => s.component_id!)))
  }, [pending])

  const handleValue = useCallback((value: string, source: Source) => {
    queue.current = queue.current.then(async () => {
      const { armed: next, action } = reduceScan(armedRef.current, value, Date.now(), props.current.machineCode)
      armedRef.current = next
      setArmed(next)
      if (action.type === 'armed') {
        beep('arm')
        setFeedback({ kind: 'armed', slot: action.slot })
        return
      }
      const { data, error } = await supabase.rpc('production_job_scan_apply', {
        p_machine: props.current.machineId,
        p_slot: action.slot,
        p_slot_code: action.code,
        p_batch: action.batch,
        p_source: source,
        p_error: action.type === 'error' ? action.message : null
      })
      if (error || !data) {
        const message = `Skan „${value.slice(0, 64)}” nie dotarł do bazy — nic nie zapisano. ${error?.message ?? ''}`.trim()
        beep('error')
        setFeedback({ kind: 'failure', message })
        setFailures(prev => [{ id: `${Date.now()}-${prev.length}`, at: new Date().toISOString(), value: value.slice(0, 64), message }, ...prev].slice(0, 50))
        return
      }
      const scan = data as ProductionJobScan
      beep(scan.result === 'error' ? 'error' : 'ok')
      setFeedback({ kind: 'result', scan })
      setPending(prev => [scan, ...prev.filter(s => s.id !== scan.id)])
      if (scan.result === 'saved' || scan.result === 'exchanged') props.current.onSaved()
    }).catch(() => {})
  }, [])

  // Czytnik jako klawiatura: przechwytujemy szybkie serie znaków zakończone Enterem, poza polami do pisania.
  useEffect(() => {
    const detector = new ScanBurstDetector()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || (event.altKey && !event.getModifierState('AltGraph'))) return
      if (isEditableTarget(event.target)) { detector.reset(); return }
      const at = performance.now()
      const inBurst = detector.inBurst(at)
      const value = detector.key(event.key, at)
      if (value) {
        event.preventDefault()
        event.stopPropagation()
        handleValue(value, 'scanner')
        return
      }
      // Znaki skanu nie mogą „klikać” przycisku z fokusem (Enter/spacja) ani przewijać strony.
      if ((event.key.length === 1 && event.key !== ' ') || inBurst) event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [handleValue])

  // Ostrzeżenie, gdy okno nie ma fokusu - wtedy czytnik pisze do innego programu.
  useEffect(() => {
    const update = () => setWindowFocused(document.hasFocus())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    const timer = window.setInterval(update, 2000)
    return () => { window.removeEventListener('focus', update); window.removeEventListener('blur', update); window.clearInterval(timer) }
  }, [])

  // Ekran nie wygasa, póki stanowisko skanowania jest otwarte.
  useEffect(() => {
    type Lock = { release: () => Promise<void> }
    let lock: Lock | null = null
    let alive = true
    const request = async () => {
      try {
        const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Lock> } }).wakeLock
        if (!wl || document.hidden) return
        const next = await wl.request('screen')
        if (alive) lock = next; else void next.release()
      } catch { /* przeglądarka bez Wake Lock - ekran wygasza się jak dotąd */ }
    }
    const onVisible = () => { if (!document.hidden) void request() }
    void request()
    document.addEventListener('visibilitychange', onVisible)
    return () => { alive = false; document.removeEventListener('visibilitychange', onVisible); void lock?.release().catch(() => {}) }
  }, [])

  // Odliczanie czasu na skan serii po skanie miejsca.
  useEffect(() => {
    if (!armed) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (armedRef.current && Date.now() - armedRef.current.at > SLOT_ARM_TIMEOUT_MS) {
        armedRef.current = null
        setArmed(null)
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [armed])

  const acknowledge = async () => {
    setAcking(true)
    const ids = pending.map(s => s.id)
    const { error } = ids.length ? await supabase.rpc('production_job_scans_acknowledge', { p_ids: ids }) : { error: null }
    setAcking(false)
    if (error) { setLoadError(`Nie udało się potwierdzić: ${error.message}`); return }
    setFailures([])
    setFeedback(null)
    setPending(prev => prev.filter(s => !ids.includes(s.id)))
    void loadPending()
  }

  const secondsLeft = armed ? Math.max(0, Math.ceil((SLOT_ARM_TIMEOUT_MS - (now - armed.at)) / 1000)) : 0
  const reviewCount = pending.length + failures.length
  const errorCount = pending.filter(s => s.result === 'error').length + failures.length

  const status = (
    <div aria-live="polite" className="space-y-2">
      {armed ? (
        <div className="rounded-xl border-2 border-amber-400 bg-amber-500/10 px-4 py-3">
          <div className="text-xs font-bold uppercase tracking-wider text-amber-300">📍 Wybrane miejsce · ⏱️ {secondsLeft} s</div>
          <div className="text-2xl font-bold text-white">{scanSlotName(armed.slot)}</div>
          <div className="text-sm text-amber-100">👉 Teraz zeskanuj etykietę półfabrykatu (serię).</div>
        </div>
      ) : (
        <div className="rounded-xl border border-navy-600 bg-navy-900 px-4 py-3 text-sm text-navy-200">
          🏷️ Zeskanuj <b className="text-white">etykietę miejsca</b>, potem <b className="text-white">etykietę półfabrykatu</b>.
        </div>
      )}
      {feedback?.kind === 'result' && (() => {
        const look = RESULT_LOOK[feedback.scan.result]
        return (
          <div className={cn('rounded-xl px-4 py-3 border-2 flex items-start gap-3', look.box)}>
            <span className="text-3xl leading-none" aria-hidden>{look.emoji}</span>
            <div className="min-w-0">
              <div className="text-base font-semibold text-white">{placeName(feedback.scan)}</div>
              {feedback.scan.batch_number && <div className={cn('font-mono text-3xl font-bold tracking-wide break-all', look.text)}>{feedback.scan.batch_number}</div>}
              <div className={cn('text-sm font-semibold', look.text)}>
                {feedback.scan.result === 'error' ? feedback.scan.message : scanResultText(feedback.scan.result, feedback.scan.previous_batch_number)}
              </div>
            </div>
          </div>
        )
      })()}
      {feedback?.kind === 'failure' && (
        <div role="alert" className="rounded-xl px-4 py-3 text-sm border-2 border-red-500/50 bg-red-500/10 text-red-300">📡❌ {feedback.message}</div>
      )}
    </div>
  )

  return (
    <div className="card space-y-3" aria-label="Skanowanie półfabrykatów">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="card-title flex items-center gap-2"><ScanLine className="w-4 h-4" /> Skanowanie półfabrykatów</div>
        <button onClick={() => setCamera(true)} className="btn-secondary flex items-center gap-2 text-sm px-3 py-2">
          <Camera size={16} /> Skanuj aparatem
        </button>
      </div>

      {!windowFocused && (
        <button onClick={() => window.focus()} role="alert"
          className="w-full text-left rounded-xl border-2 border-red-500 bg-red-500/15 px-4 py-3 text-sm text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          Okno MargoLine jest nieaktywne — czytnik nie trafi do aplikacji. Kliknij tutaj przed skanowaniem.
        </button>
      )}

      {status}

      <div className="rounded-xl border border-navy-700 bg-navy-900/60 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-base font-bold text-white">
            📋 Skany do sprawdzenia ({reviewCount})
            {errorCount > 0 && <span className="ml-2 text-red-300">· ❌ błędy: {errorCount}</span>}
          </div>
          {reviewCount > 0 && (
            <button onClick={() => void acknowledge()} disabled={acking} className="btn-primary flex items-center gap-2 text-sm px-4 py-2 disabled:opacity-40">
              <CheckCircle2 size={16} /> {acking ? 'Zapisywanie...' : 'Sprawdziłem'}
            </button>
          )}
        </div>
        {reviewCount === 0 && <p className="text-xs text-navy-500">Brak nowych skanów.</p>}
        {reviewCount > 0 && <p className="text-xs text-navy-400">✅ zapisano · 🔄 wymiana · ➖ bez zmian · ❌ nie zapisano</p>}
        {loadError && <p role="alert" className="text-xs text-red-300">{loadError}</p>}
        <ul className="divide-y divide-navy-800 max-h-80 overflow-y-auto">
          {failures.map(f => (
            <li key={f.id} className="py-2 pl-3 border-l-4 border-l-red-500 text-sm flex gap-3 items-center">
              <span className="text-xl" aria-hidden>📡</span>
              <span className="font-mono text-navy-400 shrink-0">{time(f.at)}</span>
              <span className="text-red-300 font-semibold">{f.message}</span>
            </li>
          ))}
          {pending.map(s => {
            const look = RESULT_LOOK[s.result]
            return (
              <li key={s.id} className={cn('py-2 pl-3 border-l-4 flex gap-x-3 gap-y-0.5 items-center flex-wrap', look.bar)}>
                <span className="text-xl" aria-hidden>{look.emoji}</span>
                <span className="font-mono text-xs text-navy-400 shrink-0">{time(s.scanned_at)}</span>
                <span className="text-sm text-white font-semibold">{placeName(s)}</span>
                {s.batch_number && <span className={cn('font-mono text-lg font-bold tracking-wide', look.text)}>{s.batch_number}</span>}
                <span className={cn('text-sm', look.text)}>
                  {s.result === 'error' ? (s.message ?? 'nie zapisano') : scanResultText(s.result, s.previous_batch_number)}
                </span>
                {s.source === 'camera' && <span className="text-xs text-navy-400">📷 aparat</span>}
              </li>
            )
          })}
        </ul>
      </div>

      {camera && (
        <DrenBarcodeScanner label="miejsce → seria" continuous onClose={() => setCamera(false)} onDetected={v => handleValue(v, 'camera')}
          hint="Najpierw kod etykiety miejsca (PY-…), potem kod z etykiety półfabrykatu. Aparat zostaje włączony do kolejnych skanów.">
          {status}
        </DrenBarcodeScanner>
      )}
    </div>
  )
}
