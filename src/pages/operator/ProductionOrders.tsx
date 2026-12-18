import { useEffect, useRef, useState } from 'react'
import { Camera } from 'lucide-react'
import DrenBarcodeScanner from '@/components/DrenBarcodeScanner'
import ProductionContainers from '@/components/operator/ProductionContainers'
import SemiProductScanStation from '@/components/operator/SemiProductScanStation'
import { useLabelPrinting } from '@/hooks/useLabelPrinting'
import { useSemiProductScanning } from '@/hooks/useSemiProductScanning'
import { useShiftStore } from '@/stores/shiftStore'
import { useAuthStore } from '@/stores/authStore'
import { supabase, logAudit } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import {
  ASSORTMENTS, calculateQty, ORDER_NUMBER_EDIT_MINUTES, orderNumberEditMinutesLeft,
  isPlausibleBatchNumber, isManualEntryComponent, formatJobCopyText, formatDateTime,
  type AssortmentOption
} from '@/lib/productionJobs'
import type { ProductionJob, ProductionJobComponent, ProductionJobComponentHistory, ProductionJobQueueItem } from '@/types/database'

const NO_SCAN_HIGHLIGHT: ReadonlySet<string> = new Set()

type HistoryRow = ProductionJobComponentHistory & { changed_by_profile?: { full_name: string } | { full_name: string }[] | null }

function historyOperatorName(row: HistoryRow) {
  const p = row.changed_by_profile
  if (!p) return '—'
  return Array.isArray(p) ? (p[0]?.full_name ?? '—') : p.full_name
}

// Zdefiniowane poza komponentem nadrzednym (nie w renderze) - inaczej React tworzylby
// nowy typ komponentu przy kazdym renderze rodzica i pole input traciloby fokus po
// kazdym wpisanym znaku (trzeba by bylo klikac ponownie przed kazdym kolejnym znakiem).
function ComponentRow({
  component, isLocked, isEditing, value, saving, inputRef, error, scanMode = false, manualEntry = false, highlighted = false,
  onValueChange, onSaveEntry, onStartWymiana, onCancelWymiana, onConfirmWymiana
}: {
  component: ProductionJobComponent
  /** Skanowanie z etykietą miejsca (migracja 099): pole ręczne tylko na żądanie, skan z panelu skanowania. */
  scanMode?: boolean
  /** W trybie skanowania ta pozycja jest na razie wpisywana ręcznie (MANUAL_ENTRY_COMPONENT_KEYS): pole widoczne od razu. */
  manualEntry?: boolean
  /** Pozycja ma niepotwierdzony skan - operator ma ją sprawdzić. */
  highlighted?: boolean
  isLocked: boolean
  isEditing: boolean
  value: string
  saving: boolean
  error?: string
  inputRef?: (el: HTMLInputElement | null) => void
  onValueChange: (v: string) => void
  onSaveEntry: () => void
  onStartWymiana: () => void
  onCancelWymiana: () => void
  onConfirmWymiana: () => void
}) {
  const hasValue = !!component.batch_number
  const [scanning, setScanning] = useState(false)
  // Komputer (główny wskaźnik: mysz) = stanowisko z czytnikiem kodów działającym jak klawiatura: pole jest widoczne
  // od razu, czytnik wpisuje kod i Enter zapisuje; aparat jest tylko dodatkiem. Tablet/telefon (dotyk) = skan
  // aparatem jako główna akcja, ręczne pole ukryte pod linkiem „lub wpisz ręcznie”.
  const [pointerFine] = useState(() => window.matchMedia('(pointer: fine)').matches)
  // W trybie skanowania z etykietą miejsca czytnik nie wpisuje do pola - pole ręczne jest schowane jak na tablecie.
  const scannerStation = pointerFine && !scanMode
  const [manual, setManual] = useState(false)
  const manualField = scanMode && manualEntry
  const showInput = scannerStation || manualField || manual || !!value
  // Po zapisie / anulowaniu wymiany wracamy do widoku „skanuj” (pole ręczne znów ukryte).
  useEffect(() => { setManual(false) }, [hasValue, isEditing])

  const cameraButton = (
    <button onClick={() => setScanning(true)} disabled={saving}
      aria-label={scannerStation ? `Skanuj aparatem: ${component.component_label}` : undefined}
      className={scannerStation
        ? 'btn-secondary flex items-center gap-2 text-xs px-3 py-2.5 disabled:opacity-40'
        : cn(value ? 'btn-secondary' : 'btn-primary', 'flex items-center justify-center gap-2 py-3 flex-1 min-w-[12rem] disabled:opacity-40')}>
      <Camera size={scannerStation ? 16 : 20} />
      {scannerStation ? 'Aparat' : value ? 'Skanuj ponownie' : isEditing ? 'Zeskanuj nową serię' : 'Zeskanuj kod'}
    </button>
  )

  return (
    <div data-input-context className={cn('rounded-xl bg-navy-900 border px-4 py-3', highlighted ? 'border-amber-400 ring-1 ring-amber-400/60' : 'border-navy-700')}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold text-white">{component.component_label}</span>
            {scanMode && (manualEntry
              ? <span className="text-[11px] font-bold px-2 py-0.5 rounded-lg border border-sky-500/40 bg-sky-500/10 text-sky-300">✍️ wpis ręczny</span>
              : <span className="text-[11px] font-bold px-2 py-0.5 rounded-lg border border-violet-500/40 bg-violet-500/10 text-violet-300">📷 skan</span>)}
          </div>
          <div className="mt-1 flex items-center gap-2 flex-wrap">
            {hasValue ? (
              <span className={cn('font-mono text-xl font-bold tracking-wide', highlighted ? 'text-amber-300' : 'text-green-300')}>
                {highlighted ? '🔔' : '✅'} {component.batch_number}
              </span>
            ) : (
              <span className="text-sm font-semibold text-amber-300/90">⏳ Brak wpisu</span>
            )}
            {highlighted && <span className="text-xs font-semibold text-amber-300">do sprawdzenia</span>}
            {component.entered_at && <span className="text-xs text-navy-500">🕒 {new Date(component.entered_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>}
          </div>
        </div>
        <span className={cn(
          'text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-lg border',
          component.status === 'aktywny' ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-navy-600 text-navy-400'
        )}>
          {component.status}
        </span>
      </div>

      {/* Wpis i wymiana dla każdego półfabrykatu (patrz scannerStation wyżej). */}
      {!isLocked && (!hasValue || isEditing) && (
        <div className="mt-3 space-y-2">
          {!scannerStation && !scanMode && (
            <div className="flex flex-wrap items-center gap-2">
              {cameraButton}
              {isEditing && <button onClick={onCancelWymiana} disabled={saving} className="btn-secondary text-xs px-3 py-3">Anuluj</button>}
            </div>
          )}
          {showInput ? (
            <div className="flex flex-wrap items-center gap-2">
              <input ref={isEditing ? undefined : inputRef} value={value} onChange={e => onValueChange(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !saving) (isEditing ? onConfirmWymiana : onSaveEntry)()
                  if (e.key === 'Escape' && isEditing && !saving) onCancelWymiana()
                }}
                aria-label={`${isEditing ? 'Nowy numer' : 'Numer'} serii: ${component.component_label}`}
                placeholder={scannerStation
                  ? (isEditing ? 'Zeskanuj czytnikiem nową serię lub wpisz... (Enter = zapisz, Esc = anuluj)' : 'Zeskanuj czytnikiem lub wpisz... (Enter = zapisz)')
                  : scanMode
                    ? (isEditing ? 'Wpisz nową serię... (Enter = zapisz, Esc = anuluj)' : 'Wpisz numer serii... (Enter = zapisz)')
                    : (isEditing ? 'Nowa seria / partia...' : 'Numer serii / partii...')}
                autoComplete="off" enterKeyHint="done"
                autoFocus={(manual || (scannerStation && isEditing)) && !window.matchMedia('(any-pointer: coarse)').matches}
                disabled={saving} className={cn('input font-mono flex-1 min-w-[180px] disabled:opacity-40', scanMode ? 'text-base' : 'text-sm')} />
              <button onClick={isEditing ? onConfirmWymiana : onSaveEntry} disabled={saving || !value.trim()}
                className="btn-primary text-xs px-4 py-2.5 disabled:opacity-40">
                {saving ? 'Zapisywanie...' : isEditing ? 'Zatwierdź wymianę' : 'Zapisz serię'}
              </button>
              {scannerStation && cameraButton}
              {(scannerStation || scanMode) && isEditing && <button onClick={onCancelWymiana} disabled={saving} className="btn-secondary text-xs px-3 py-2.5">Anuluj</button>}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={() => setManual(true)} disabled={saving}
                className="text-xs text-navy-400 hover:text-white underline disabled:opacity-40">
                {scanMode ? 'wpisz ręcznie' : 'lub wpisz ręcznie'}
              </button>
              {scanMode && isEditing && <button onClick={onCancelWymiana} disabled={saving} className="text-xs text-navy-400 hover:text-white underline disabled:opacity-40">Anuluj wymianę</button>}
            </div>
          )}
        </div>
      )}

      {!isLocked && hasValue && !isEditing && (
        <button onClick={onStartWymiana} className="btn-secondary text-xs px-3 py-1.5 mt-3">
          Wymiana
        </button>
      )}

      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      {scanning && !isLocked && (
        <DrenBarcodeScanner label={component.component_label}
          onClose={() => setScanning(false)}
          onDetected={number => { onValueChange(number); setScanning(false) }} />
      )}
    </div>
  )
}

async function fetchCurrentJob(machineId: string) {
  // Pokazuje najnowsze zlecenie automatu NIEZALEZNIE od statusu (nie tylko 'active') -
  // inaczej zatwierdzone zlecenie znikaloby calkowicie z widoku po odswiezeniu strony
  // i nie dalo by sie go juz nigdy przywrocic do edycji (przycisk "Przywroc do edycji"
  // bylby nieosiagalny).
  const { data } = await supabase
    .from('production_jobs')
    .select('*')
    .eq('machine_id', machineId)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return data as ProductionJob | null
}

async function fetchComponents(jobId: string) {
  const { data } = await supabase
    .from('production_job_components')
    .select('*')
    .eq('job_id', jobId)
    .order('sort_order')
  return (data ?? []) as ProductionJobComponent[]
}

async function fetchHistory(jobId: string) {
  const { data } = await supabase
    .from('production_job_component_history')
    .select('*, changed_by_profile:profiles!changed_by(full_name)')
    .eq('job_id', jobId)
    .order('changed_at', { ascending: false })
  return (data ?? []) as HistoryRow[]
}

export default function OperatorProductionOrders() {
  const { activeShift, activeMachine } = useShiftStore()
  const { profile } = useAuthStore()
  // Pojemniki / etykiety: globalny przełącznik admina (087) + etykiety włączone na tym automacie (088).
  const labelPrinting = useLabelPrinting(activeMachine?.id)
  // Skanowanie półfabrykatów z etykietą miejsca: przełącznik admina + włączenie na automacie (migracja 099).
  const scanning = useSemiProductScanning(activeMachine?.id)

  const [job, setJob] = useState<ProductionJob | null>(null)
  const [components, setComponents] = useState<ProductionJobComponent[]>([])
  const [history, setHistory] = useState<HistoryRow[]>([])
  const [loading, setLoading] = useState(true)
  // Pozwala rozpoczac zupelnie nowe zlecenie mimo ze ostatnie (zatwierdzone) wciaz
  // jest widoczne - operator wybiera: przywrocic stare do edycji albo zaczac nowe.
  const [showStartForm, setShowStartForm] = useState(false)

  // Start formularza — numer zlecenia w formacie Z/NN/MM/RR, "Z/" jest stalym prefiksem,
  // operator wpisuje tylko czesc zmienna (numer/miesiac/rok) - eliminuje literowki w prefiksie.
  const [orderNumberPart, setOrderNumberPart] = useState('')
  const [orderMonthPart, setOrderMonthPart] = useState('')
  const [orderYearPart, setOrderYearPart] = useState('')
  const orderNumberPartRef = useRef<HTMLInputElement>(null)
  const orderMonthPartRef = useRef<HTMLInputElement>(null)
  const orderYearPartRef = useRef<HTMLInputElement>(null)
  const labelCountRef = useRef<HTMLInputElement>(null)
  const [selectedAssortment, setSelectedAssortment] = useState('')
  const [labelCount, setLabelCount] = useState('')
  const [startErrors, setStartErrors] = useState<string[]>([])
  const [starting, setStarting] = useState(false)

  // Wpis / wymiana pojedynczego komponentu
  const [entryValues, setEntryValues] = useState<Record<string, string>>({})
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [savingKey, setSavingKey] = useState<string | null>(null)

  // Korekta numeru zlecenia (dopoki zlecenie nie zostalo zatwierdzone)
  const [editingOrderNumber, setEditingOrderNumber] = useState(false)
  const [orderNumberEdit, setOrderNumberEdit] = useState('')
  const [orderNumberEditError, setOrderNumberEditError] = useState('')
  const [savingOrderNumber, setSavingOrderNumber] = useState(false)

  const [entryError, setEntryError] = useState<{ id: string; message: string } | null>(null)
  const [confirmErrors, setConfirmErrors] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'ok' | 'fail'>('idle')
  // Pierwsze zlecenie z kolejki automatu (migracja 094) - operator rozpoczyna je po zatwierdzeniu bieżącego.
  const [nextQueued, setNextQueued] = useState<ProductionJobQueueItem | null>(null)
  const [queueStarting, setQueueStarting] = useState(false)
  const [queueError, setQueueError] = useState('')
  // Pozycje z niepotwierdzonymi skanami (podświetlone, operator ma je sprawdzić).
  const [scanHighlight, setScanHighlight] = useState<ReadonlySet<string>>(NO_SCAN_HIGHLIGHT)

  // Rejestr pol wpisu (tylko pierwszy wpis, nie wymiana) do automatycznego
  // przenoszenia fokusu na kolejna pusta pozycje po zapisie - operator wpisuje
  // 20 numerow serii pod rzad, wiec nie powinien musiec klikac w kazde pole recznie.
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({})

  // load(silent) nie pokazuje pelnoekranowego "Ladowanie..." przy odswiezaniu po
  // zapisie pojedynczego pola - tylko przy pierwszym wejsciu na strone. Bez tego
  // cala lista znikala i wracala po kazdym wpisanym numerze serii.
  const load = async (silent = false) => {
    if (!activeMachine) { setLoading(false); return }
    if (!silent) setLoading(true)
    const [current, queued] = await Promise.all([
      fetchCurrentJob(activeMachine.id),
      supabase.from('production_job_queue').select('*').eq('machine_id', activeMachine.id).order('position').limit(1)
        .then(({ data, error }) => (error ? null : (data?.[0] as ProductionJobQueueItem | undefined) ?? null))
    ])
    setJob(current)
    setNextQueued(queued)
    if (current) {
      const [comps, hist] = await Promise.all([fetchComponents(current.id), fetchHistory(current.id)])
      setComponents(comps)
      setHistory(hist)
    } else {
      setComponents([])
      setHistory([])
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [activeMachine?.id])

  // Automat, na którym zlecenia zakłada kierownik (migracja 090): operator nie zakłada ani nie zmienia zlecenia.
  // Ekran sam sprawdza co 20 s, czy kierownik dodał nowe zlecenie albo przezbroił automat (zakończył trwające).
  const managerJobs = !!activeMachine?.jobs_by_manager
  useEffect(() => {
    if (!managerJobs) return
    const timer = window.setInterval(() => { void load(true) }, 20_000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managerJobs, activeMachine?.id])

  // Po wejsciu na strone z juz rozpoczetym zleceniem, ustaw fokus od razu na
  // pierwsza pusta pozycje - operator moze zaczac wpisywac bez klikania.
  useEffect(() => {
    if (loading || !job || scanning || window.matchMedia('(any-pointer: coarse)').matches) return
    const firstEmpty = [...components].sort((a, b) => a.sort_order - b.sort_order).find(c => !c.batch_number)
    if (firstEmpty) requestAnimationFrame(() => inputRefs.current[firstEmpty.id]?.focus())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, job?.id])

  const assortment: AssortmentOption | undefined = ASSORTMENTS.find(a => a.name === selectedAssortment)
  const previewQty = assortment && labelCount ? calculateQty(parseInt(labelCount) || 0, assortment.multiplier) : 0

  const handleStart = async () => {
    const errs: string[] = []
    if (!activeShift || !activeMachine || !profile) { errs.push('Brak aktywnej zmiany.'); setStartErrors(errs); return }
    const orderNumber = `Z/${orderNumberPart.trim()}/${orderMonthPart.trim()}/${orderYearPart.trim()}`
    if (!/^Z\/\d+\/(?:0[1-9]|1[0-2])\/\d{2}$/.test(orderNumber)) {
      errs.push('Wpisz pełny numer zlecenia (numer / miesiąc / rok), np. Z/01/07/26.')
    }
    if (!assortment) errs.push('Wybierz asortyment.')
    const count = parseInt(labelCount)
    if (!labelCount || isNaN(count) || count <= 0) errs.push('Wpisz liczbę etykiet większą od zera.')
    if (errs.length) { setStartErrors(errs); return }

    setStarting(true)
    setStartErrors([])
    const qty = calculateQty(count, assortment!.multiplier)
    const { data, error } = await supabase.from('production_jobs').insert({
      order_number: orderNumber,
      assortment_name: assortment!.name,
      assortment_length_cm: assortment!.length_cm,
      label_count: count,
      multiplier: assortment!.multiplier,
      calculated_qty: qty,
      machine_id: activeMachine!.id,
      shift_id: activeShift!.id,
      operator_id: profile!.id,
      shift_type: activeShift!.shift_type
    }).select('*').single()

    if (error) {
      const message = error.message.includes('idx_production_jobs_one_active_per_machine')
        ? 'Na tym automacie jest już aktywne zlecenie. Odśwież stronę.'
        : error.message.includes('production_jobs_order_number_key')
          ? `Zlecenie ${orderNumber} już istnieje.`
          : `Nie udało się rozpocząć zlecenia: ${error.message}`
      setStartErrors([message])
      setStarting(false)
      return
    }

    void logAudit('production_job_start', 'production_jobs', data.id, undefined, {
      order_number: orderNumber, assortment_name: assortment!.name, label_count: count, calculated_qty: qty, machine_id: activeMachine!.id
    }).catch(() => {})
    setOrderNumberPart('')
    setOrderMonthPart('')
    setOrderYearPart('')
    setSelectedAssortment('')
    setLabelCount('')
    setStarting(false)
    setShowStartForm(false)
    setJob(data as ProductionJob)
    setComponents([])
    setHistory([])
    setEntryValues({})
    setEditingKey(null)
    setEntryError(null)
    setConfirmErrors([])
    setEditingOrderNumber(false)
    const [comps, hist] = await Promise.all([fetchComponents(data.id), fetchHistory(data.id)])
    setComponents(comps)
    setHistory(hist)
  }

  const reportEntryError = (component: ProductionJobComponent, message: string) => {
    setEntryError({ id: component.id, message })
    setConfirmErrors([message])
  }

  const handleSaveEntry = async (component: ProductionJobComponent) => {
    const value = (entryValues[component.id] ?? '').trim()
    if (!isPlausibleBatchNumber(value)) {
      reportEntryError(component, `Podaj konkretny numer serii dla: ${component.component_label}`)
      return
    }
    if (!profile || !job || job.status !== 'active') {
      reportEntryError(component, 'Przywróć zlecenie do edycji i sprawdź zalogowanie.')
      return
    }
    setSavingKey(component.id)
    setEntryError(null)
    try {
      const { data, error } = await supabase.from('production_job_components').update({
        batch_number: value, status: 'aktywny', entered_at: new Date().toISOString(), entered_by: profile.id
      }).eq('id', component.id).eq('job_id', job.id).is('batch_number', null).select('*').single()
      if (error) throw error
      if (!data) throw new Error('Nie zapisano partii. Odśwież dane zlecenia.')
      setComponents(prev => prev.map(c => c.id === component.id ? data as ProductionJobComponent : c))
      setEntryValues(prev => { const next = { ...prev }; delete next[component.id]; return next })
      setConfirmErrors([])
      const next = components.filter(c => c.sort_order > component.sort_order && !c.batch_number)
        .sort((a, b) => a.sort_order - b.sort_order)[0]
      if (window.matchMedia('(any-pointer: coarse)').matches) {
        const focused = document.activeElement
        if (focused instanceof HTMLInputElement) focused.blur()
      } else if (scanning) {
        // Fokus nie zostaje w polu - kolejny skan czytnika trafia do panelu skanowania, nie do pola.
        const focused = document.activeElement
        if (focused instanceof HTMLInputElement) focused.blur()
      } else if (next) requestAnimationFrame(() => inputRefs.current[next.id]?.focus())
      // A separate audit request must not block confirmation of a saved batch.
      void logAudit('production_job_component_update', 'production_job_components', component.id, undefined, { batch_number: value }).catch(() => {})
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'Sprawdź połączenie i spróbuj ponownie.'
      reportEntryError(component, `Nie udało się zapisać serii: ${message}`)
    } finally {
      setSavingKey(null)
    }
  }

  const handleConfirmWymiana = async (component: ProductionJobComponent) => {
    const value = (entryValues[component.id] ?? '').trim()
    if (!isPlausibleBatchNumber(value)) {
      reportEntryError(component, `Podaj konkretny nowy numer serii dla: ${component.component_label}`)
      return
    }
    if (!profile || !job || job.status !== 'active') {
      reportEntryError(component, 'Przywróć zlecenie do edycji i sprawdź zalogowanie.')
      return
    }
    setSavingKey(component.id)
    setEntryError(null)
    try {
      const { error, data: histRow } = await supabase.rpc('production_job_exchange_batch', {
        p_component: component.id, p_job: component.job_id, p_previous: component.batch_number, p_batch: value
      })
      if (error) {
        if (error.code === 'PGRST202') throw new Error('Zapis wymian wymaga aktualizacji aplikacji przez administratora. Wpisany numer pozostał w polu.')
        throw error
      }
      if (!histRow) throw new Error('Baza nie potwierdziła wymiany. Odśwież dane zlecenia.')
      setComponents(prev => prev.map(c => c.id === component.id
        ? { ...c, batch_number: value, entered_at: histRow.changed_at, entered_by: profile.id, status: 'aktywny' as const } : c))
      setHistory(prev => [{ ...(histRow as HistoryRow), changed_by_profile: { id: profile.id, full_name: profile.full_name ?? '—' } }, ...prev])
      setEntryValues(prev => { const next = { ...prev }; delete next[component.id]; return next })
      setEditingKey(null)
      setConfirmErrors([])
      void logAudit('production_job_component_update', 'production_job_components', component.id,
        { batch_number: component.batch_number }, { batch_number: value }).catch(() => {})
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'Sprawdź połączenie i spróbuj ponownie.'
      reportEntryError(component, `Nie udało się zapisać wymiany: ${message}`)
    } finally {
      setSavingKey(null)
    }
  }

  const startEditOrderNumber = () => {
    if (!job) return
    if (orderNumberEditMinutesLeft(job.started_at) <= 0) return
    setOrderNumberEdit(job.order_number)
    setOrderNumberEditError('')
    setEditingOrderNumber(true)
  }

  const handleSaveOrderNumber = async () => {
    if (!job) return
    const value = orderNumberEdit.trim()
    if (!value) {
      setOrderNumberEditError('Numer zlecenia nie może być pusty.')
      return
    }
    if (value === job.order_number) { setEditingOrderNumber(false); return }
    if (!window.confirm(`Zmienić numer TRWAJĄCEGO zlecenia ${job.order_number} na ${value}?

To poprawia literówkę - NIE rozpoczyna nowego zlecenia. Jeśli zaczynasz nowe zlecenie, anuluj, zatwierdź bieżące i rozpocznij nowe.`)) return
    setSavingOrderNumber(true)
    const { error } = await supabase.from('production_jobs').update({ order_number: value }).eq('id', job.id)
    setSavingOrderNumber(false)
    if (error) {
      setOrderNumberEditError(error.message.includes('production_jobs_order_number_key')
        ? `Zlecenie ${value} już istnieje.`
        : `Nie udało się zapisać: ${error.message}`)
      return
    }
    await logAudit('production_job_start', 'production_jobs', job.id, { order_number: job.order_number }, { order_number: value })
    setJob(prev => prev ? { ...prev, order_number: value } : prev)
    setEditingOrderNumber(false)
  }

  const handleConfirmJob = async () => {
    const errs: string[] = []
    if (!job) return
    if (!job.assortment_name) errs.push('Brak asortymentu.')
    if (!job.label_count || job.label_count <= 0) errs.push('Liczba etykiet musi być większa od zera.')
    if (!job.calculated_qty || job.calculated_qty <= 0) errs.push('System nie przeliczył ilości sztuk.')
    if (!job.machine_id) errs.push('Brak informacji o automacie.')
    if (!job.operator_id) errs.push('Brak informacji o operatorze.')
    if (!job.started_at) errs.push('Brak daty/godziny rozpoczęcia.')

    const missing = components.filter(c => !isPlausibleBatchNumber(c.batch_number))
    if (missing.length > 0) {
      errs.push(`Brakuje poprawnych numerów serii dla: ${missing.map(m => m.component_label).join(', ')}`)
    }

    if (errs.length > 0) {
      setConfirmErrors(['Nie można zatwierdzić zlecenia. Uzupełnij wymagane dane zlecenia i półfabrykatów.', ...errs])
      return
    }

    setConfirming(true)
    setConfirmErrors([])
    const confirmedAt = new Date().toISOString()
    const { error } = await supabase.from('production_jobs').update({
      status: 'confirmed',
      confirmed_at: confirmedAt,
      confirmed_by: profile!.id
    }).eq('id', job.id)
    setConfirming(false)
    if (error) {
      setConfirmErrors([`Nie udało się zatwierdzić zlecenia: ${error.message}`])
      return
    }
    setJob(prev => prev ? { ...prev, status: 'confirmed', confirmed_at: confirmedAt, confirmed_by: profile!.id } : prev)
  }

  const handleStartQueued = async () => {
    if (!nextQueued) return
    setQueueStarting(true)
    setQueueError('')
    const { error } = await supabase.rpc('production_job_queue_start', { p_id: nextQueued.id, p_close_previous: false })
    setQueueStarting(false)
    if (error) setQueueError(error.message)
    await load(true)
  }

  const handleReopenJob = async () => {
    if (!job) return
    if (!confirm('Przywrócić to zlecenie do edycji? Będzie znów można wpisywać i wymieniać numery serii.')) return
    setConfirming(true)
    setConfirmErrors([])
    const { error } = await supabase.from('production_jobs').update({
      status: 'active',
      confirmed_at: null,
      confirmed_by: null
    }).eq('id', job.id)
    setConfirming(false)
    if (error) {
      setConfirmErrors([error.message.includes('idx_production_jobs_one_active_per_machine')
        ? 'Nie można przywrócić - na tym automacie jest już inne aktywne zlecenie. Najpierw je zatwierdź.'
        : `Nie udało się przywrócić zlecenia: ${error.message}`])
      return
    }
    await logAudit('production_job_start', 'production_jobs', job.id,
      { status: 'confirmed' }, { status: 'active', reopened_by: profile!.id })
    setJob(prev => prev ? { ...prev, status: 'active', confirmed_at: null, confirmed_by: null } : prev)
  }

  const handleCopyPreview = async () => {
    if (!job) return
    const text = formatJobCopyText({
      job,
      machineName: activeMachine?.name ?? '—',
      operatorName: profile?.full_name ?? '—',
      components,
      history: history.map(h => ({
        ...h,
        component_label: components.find(c => c.id === h.component_id)?.component_label,
        changed_by_name: historyOperatorName(h)
      }))
    })
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('ok')
    } catch {
      setCopyStatus('fail')
    }
    setTimeout(() => setCopyStatus('idle'), 2500)
  }

  if (!activeShift || !activeMachine) {
    return (
      <div className="max-w-md mx-auto text-center py-16">
        <p className="text-navy-400">Brak aktywnej zmiany.</p>
      </div>
    )
  }

  if (loading) return <div className="text-center py-16 text-navy-500">Ładowanie...</div>

  const isLocked = job?.status === 'confirmed'
  const standardComponents = components.filter(c => !c.is_dren)
  // Reverse the two visible spools per station; IDs, labels and batches stay together.
  const drenComponents = components.filter(c => c.is_dren).sort((a, b) => {
    const rank = (c: ProductionJobComponent) => c.sort_order + (c.component_key.endsWith('_lewa') ? 1 : c.component_key.endsWith('_prawa') ? -1 : 0)
    return rank(a) - rank(b)
  })
  const standardFilled = standardComponents.filter(c => isPlausibleBatchNumber(c.batch_number)).length
  const drenFilled = drenComponents.filter(c => isPlausibleBatchNumber(c.batch_number)).length

  const renderComponentRow = (component: ProductionJobComponent) => (
    <ComponentRow
      key={component.id}
      component={component}
      isLocked={isLocked}
      isEditing={editingKey === component.id}
      value={entryValues[component.id] ?? ''}
      error={entryError?.id === component.id ? entryError.message : undefined}
      saving={savingKey === component.id}
      scanMode={scanning}
      manualEntry={isManualEntryComponent(component.component_key)}
      highlighted={scanHighlight.has(component.id)}
      inputRef={el => { inputRefs.current[component.id] = el }}
      onValueChange={v => setEntryValues(prev => ({ ...prev, [component.id]: v }))}
      onSaveEntry={() => handleSaveEntry(component)}
      onStartWymiana={() => { setEditingKey(component.id); setEntryValues(prev => ({ ...prev, [component.id]: '' })) }}
      onCancelWymiana={() => setEditingKey(null)}
      onConfirmWymiana={() => handleConfirmWymiana(component)}
    />
  )

  return (
    <div className="production-orders max-w-3xl mx-auto space-y-5 py-2">
      <div>
        <h1 className="text-xl font-bold text-white">Zlecenie produkcyjne</h1>
        <p className="text-navy-400 text-sm">{activeMachine.name} · Zmiana {activeShift.shift_type}</p>
      </div>

      {managerJobs && (!job || isLocked) && (
        <div className="card border-cyan-500/30 bg-cyan-500/5 text-sm text-cyan-100">
          <div className="font-bold text-white mb-1">Zlecenia na tym automacie dodaje kierownik</div>
          {job ? `Zlecenie ${job.order_number} jest zatwierdzone. ` : 'Na tym automacie nie ma trwającego zlecenia. '}
          {nextQueued ? 'Kierownik zaplanował następne zlecenie:' : 'Gdy kierownik doda nowe zlecenie, pojawi się tutaj samo — wtedy wpisz serie półfabrykatów.'}
          {nextQueued && (
            <div className="mt-3 rounded-xl border border-cyan-500/40 bg-navy-900 p-3 space-y-2" aria-label="Następne zlecenie z kolejki">
              <div className="font-mono text-lg font-bold text-white">{nextQueued.order_number}</div>
              <div className="text-sm text-navy-300">{nextQueued.assortment_name} · {nextQueued.label_count.toLocaleString('pl-PL')} etykiet</div>
              {queueError && <p role="alert" className="text-sm text-red-300">{queueError}</p>}
              <button onClick={() => void handleStartQueued()} disabled={queueStarting} className="btn-primary w-full py-3 disabled:opacity-40">
                {queueStarting ? 'Rozpoczynanie...' : `Rozpocznij zlecenie ${nextQueued.order_number}`}
              </button>
            </div>
          )}
        </div>
      )}

      {(!job || showStartForm) && !managerJobs && (
        <div className="card space-y-4">
          {job && (
            <div className="rounded-xl border border-navy-700 bg-navy-900 p-3 text-sm text-navy-300 flex items-center justify-between gap-3">
              <span>Ostatnie zlecenie na tym automacie ({job.order_number}) wciąż istnieje i można je przywrócić.</span>
              <button onClick={() => setShowStartForm(false)} className="btn-secondary text-xs px-3 py-1.5 shrink-0">Anuluj</button>
            </div>
          )}
          {startErrors.length > 0 && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 space-y-1">
              {startErrors.map((e, i) => <p key={i} className="text-sm text-red-300">• {e}</p>)}
            </div>
          )}
          <div>
            <label className="label">Numer zlecenia</label>
            <div className="flex items-center gap-1.5 mt-1">
              <span className="font-mono text-navy-400 text-sm">Z /</span>
              <input
                ref={orderNumberPartRef}
                value={orderNumberPart}
                onChange={e => setOrderNumberPart(e.target.value)}
                onPaste={e => {
                  const fullNumber = /^Z\s*\/\s*(\d+)\s*\/\s*(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/i.exec(e.clipboardData.getData('text').trim())
                  if (!fullNumber) return
                  e.preventDefault()
                  setOrderNumberPart(fullNumber[1])
                  setOrderMonthPart(fullNumber[2])
                  setOrderYearPart(fullNumber[3])
                }}
                onKeyDown={e => { if (e.key === 'Enter') orderMonthPartRef.current?.focus() }}
                placeholder="numer"
                inputMode="numeric"
                autoFocus={!window.matchMedia('(any-pointer: coarse)').matches}
                className="input font-mono w-16 text-center"
              />
              <span className="font-mono text-navy-400">/</span>
              <input
                ref={orderMonthPartRef}
                value={orderMonthPart}
                onChange={e => setOrderMonthPart(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') orderYearPartRef.current?.focus() }}
                placeholder="MM"
                inputMode="numeric"
                className="input font-mono w-14 text-center"
              />
              <span className="font-mono text-navy-400">/</span>
              <input
                ref={orderYearPartRef}
                value={orderYearPart}
                onChange={e => setOrderYearPart(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') labelCountRef.current?.focus() }}
                placeholder="RR"
                inputMode="numeric"
                className="input font-mono w-14 text-center"
              />
            </div>
            <div className="text-xs text-navy-500 mt-1">
              Wpisz numer, miesiąc i rok lub wklej pełny numer w pierwsze pole, np. Z/21/10/26.
            </div>
          </div>
          <div>
            <label className="label">Asortyment</label>
            <select value={selectedAssortment} onChange={e => setSelectedAssortment(e.target.value)} className="input mt-1">
              <option value="">Wybierz asortyment...</option>
              {ASSORTMENTS.map(a => <option key={a.name} value={a.name}>{a.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Liczba etykiet</label>
            <input
              ref={labelCountRef}
              type="number" min={1} value={labelCount}
              onChange={e => setLabelCount(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleStart() }}
              placeholder="np. 200" className="input mt-1 font-mono"
            />
          </div>
          {assortment && labelCount && (
            <div className="rounded-xl bg-navy-900 border border-navy-700 p-3 text-sm">
              <span className="text-navy-400">Przelicznik: </span>
              <span className="font-mono text-white font-bold">{assortment.multiplier}</span>
              <span className="text-navy-400"> · Ilość sztuk: </span>
              <span className="font-mono text-brand font-bold">{previewQty.toLocaleString('pl-PL')}</span>
            </div>
          )}
          <button onClick={handleStart} disabled={starting} className="btn-primary w-full py-3 disabled:opacity-40">
            {starting ? 'Rozpoczynanie...' : 'Rozpocznij nowe zlecenie'}
          </button>
        </div>
      )}

      {job && (!showStartForm || managerJobs) && (
        <>
          {labelPrinting && <ProductionContainers job={job} machine={activeMachine} components={components}
            operatorName={profile?.full_name ?? ''} locked={isLocked}
            shift={activeShift} canReprintAll={profile?.role === 'manager' || profile?.role === 'admin'} />}

          <div className="card space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="card-title">Dane zlecenia</div>
              <div className="flex items-center gap-2">
                {isLocked && !managerJobs && (
                  <button onClick={() => { setSelectedAssortment(''); setLabelCount(''); setOrderNumberPart(''); setOrderMonthPart(''); setOrderYearPart(''); setStartErrors([]); setShowStartForm(true) }} className="text-xs text-navy-400 hover:text-white underline">
                    Rozpocznij nowe zlecenie
                  </button>
                )}
                <span className={cn(
                  'text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-lg border',
                  isLocked ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                )}>
                  {isLocked ? 'Zatwierdzone' : 'W trakcie'}
                </span>
                {isLocked && (
                  <button onClick={handleReopenJob} disabled={confirming}
                    className="text-xs text-brand hover:text-brand-light underline disabled:opacity-40">
                    {confirming ? 'Przywracanie...' : 'Przywróć do edycji'}
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
              <div className="col-span-2 sm:col-span-1">
                <div className="text-navy-500 text-xs">Numer zlecenia</div>
                {editingOrderNumber ? (
                  <div className="mt-1 space-y-1.5">
                    <div className="flex gap-1.5">
                      <input
                        value={orderNumberEdit}
                        onChange={e => { setOrderNumberEdit(e.target.value); setOrderNumberEditError('') }}
                        className="input font-mono text-sm py-1.5 flex-1"
                        autoFocus={!window.matchMedia('(any-pointer: coarse)').matches}
                      />
                      <button onClick={handleSaveOrderNumber} disabled={savingOrderNumber}
                        className="btn-primary text-xs px-3 disabled:opacity-40">Zapisz</button>
                      <button onClick={() => setEditingOrderNumber(false)} className="btn-secondary text-xs px-3">Anuluj</button>
                    </div>
                    {orderNumberEditError && <div className="text-xs text-red-300">{orderNumberEditError}</div>}
                    <div className="text-xs text-navy-500">Tylko poprawa literówki (do {ORDER_NUMBER_EDIT_MINUTES} min od startu). Nowe zlecenie: zatwierdź to i rozpocznij nowe.</div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="font-mono text-white">{job.order_number}</div>
                    {!isLocked && !managerJobs && orderNumberEditMinutesLeft(job.started_at) > 0 && (
                      <button onClick={startEditOrderNumber} className="text-xs text-brand hover:text-brand-light underline"
                        title={`Poprawa literówki — jeszcze ${orderNumberEditMinutesLeft(job.started_at)} min`}>Popraw numer</button>
                    )}
                  </div>
                )}
              </div>
              <div><div className="text-navy-500 text-xs">Numer serii</div><div className="font-mono text-white">{job.series_number ?? '—'}</div></div>
              <div><div className="text-navy-500 text-xs">Start</div><div className="text-white">{new Date(job.started_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div></div>
              {isLocked && job.confirmed_at && (
                <div>
                  <div className="text-navy-500 text-xs">Data zatwierdzenia</div>
                  <time dateTime={job.confirmed_at} className="text-white">{formatDateTime(job.confirmed_at)}</time>
                </div>
              )}
              <div><div className="text-navy-500 text-xs">Automat</div><div className="text-white">{activeMachine.name}</div></div>
              <div><div className="text-navy-500 text-xs">Zmiana</div><div className="text-white">{job.shift_type}</div></div>
              <div><div className="text-navy-500 text-xs">Operator</div><div className="text-white">{profile?.full_name}</div></div>
              <div><div className="text-navy-500 text-xs">Asortyment</div><div className="text-white">{job.assortment_name}</div></div>
              <div><div className="text-navy-500 text-xs">Liczba etykiet</div><div className="font-mono text-white">{job.label_count}</div></div>
              <div><div className="text-navy-500 text-xs">Przelicznik</div><div className="font-mono text-white">{job.multiplier}</div></div>
              <div className="col-span-2 sm:col-span-1"><div className="text-navy-500 text-xs">Ilość sztuk</div><div className="font-mono text-brand font-bold text-base">{job.calculated_qty.toLocaleString('pl-PL')}</div></div>
            </div>
          </div>

          {scanning && (
            <SemiProductScanStation machineId={activeMachine.id} machineCode={activeMachine.code}
              onSaved={() => { void load(true) }} onPendingComponents={setScanHighlight} />
          )}

          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <div className="card-title">Półfabrykaty</div>
              <span className={cn(
                'text-xs font-bold font-mono px-2 py-1 rounded-lg border',
                standardFilled === standardComponents.length ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-navy-600 text-navy-400'
              )}>
                {standardFilled}/{standardComponents.length}
              </span>
            </div>
            <div className="space-y-2">
              {standardComponents.map(renderComponentRow)}
            </div>
          </div>

          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <div className="card-title">Dren</div>
              <span className={cn(
                'text-xs font-bold font-mono px-2 py-1 rounded-lg border',
                drenFilled === drenComponents.length ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-navy-600 text-navy-400'
              )}>
                {drenFilled}/{drenComponents.length}
              </span>
            </div>
            {!isLocked && !scanning && <p className="text-sm text-navy-400">Wybierz stację i zeskanuj kod kreskowy z etykiety drenu lub wpisz numer serii ręcznie, jeśli etykieta nie ma kodu.</p>}
            <div className="space-y-2">
              {drenComponents.map(renderComponentRow)}
            </div>
          </div>

          {history.length > 0 && (
            <details className="card group" aria-label="Historia wymian">
              <summary className="card-title cursor-pointer select-none list-none flex items-center justify-between">
                <span>Historia wymian półfabrykatów ({history.length})</span>
                <span className="text-xs font-normal text-navy-400 group-open:hidden">pokaż</span>
                <span className="text-xs font-normal text-navy-400 hidden group-open:inline">ukryj</span>
              </summary>
              <div className="space-y-2 mt-3">
              {history.map(h => (
                <div key={h.id} className="text-xs text-navy-300 border-b border-navy-800 pb-2 last:border-0">
                  {new Date(h.changed_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}{' '}
                  <span className="text-white font-semibold">{components.find(c => c.id === h.component_id)?.component_label ?? '—'}</span>
                  {' '}zmieniono z <span className="font-mono">{h.previous_batch_number ?? '—'}</span> na <span className="font-mono text-white">{h.new_batch_number}</span>
                  {' '}· {historyOperatorName(h)}
                </div>
              ))}
              </div>
            </details>
          )}

          {confirmErrors.length > 0 && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 space-y-1">
              {confirmErrors.map((e, i) => <p key={i} className={cn('text-sm', i === 0 ? 'text-red-300 font-bold' : 'text-red-300')}>• {e}</p>)}
            </div>
          )}

          <div className="flex gap-3">
            <button onClick={handleCopyPreview} className="btn-secondary flex-1 py-3">
              {copyStatus === 'ok' ? 'Skopiowano ✓' : copyStatus === 'fail' ? 'Nie udało się skopiować' : 'Skopiuj podgląd zlecenia'}
            </button>
            {!isLocked && (
              <button onClick={handleConfirmJob} disabled={confirming} className="btn-primary flex-1 py-3 disabled:opacity-40">
                {confirming ? 'Zatwierdzanie...' : 'Zatwierdź zlecenie'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
