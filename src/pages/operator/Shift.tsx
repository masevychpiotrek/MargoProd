import { useState, useEffect, useRef } from 'react'
import { isProPlannedHours, parseShiftEndCount } from '@/lib/isProProduction'
import IsProProduction from '@/components/operator/IsProProduction'
import { useIsProProduction } from '@/hooks/useIsProProduction'
import { fetchCurrentRun, useChamberMachineIds } from '@/hooks/useChamberProduction'
import type { ChamberRun } from '@/lib/chamberProduction'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useShiftStore } from '@/stores/shiftStore'
import { useAuthStore } from '@/stores/authStore'
import { machineLine, profileLine } from '@/lib/productionLines'
import { supabase, getMachines, getProfiles } from '@/lib/supabase'
import { canEnterHourlyReport, cn, efficiencyColor, formatHourBlock, getReportEntryOpenAt, getShiftAutoCloseAt, getShiftDateForStart, getShiftStartAt, getShiftEndAt, getReportBlockEndAt, isShiftPastAutoClose, SHIFT_HOURS } from '@/lib/utils'
import { TimeInput } from '@/components/shared/FormControls'
import ShiftStatPhotosCard, { fetchPhotos as fetchShiftStatPhotos, fetchReadings as fetchShiftStatReadings, SHIFT_STAT_MODULES } from '@/components/operator/ShiftStatPhotosCard'
import type { HourlyReport, Machine, Profile, ShiftType } from '@/types/database'

interface ProductionOrder {
  id: string; order_number: string; target_qty: number
  produced_qty: number; status: 'active' | 'paused' | 'completed' | 'cancelled'
  notes: string | null; assortment_id: string | null
  assortment?: { name: string }
}
interface Assortment { id: string; name: string; code: string }
interface ExistingShift { id: string; ended_at: string | null; started_at?: string | null; shift_date: string; shift_type: ShiftType }
const ORDERS_ENABLED = false
const TARGET_PER_SHIFT = 18000

function minsToHHMM(mins: number): string {
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`
}

function parseHHMM(value: string): number | null {
  const clean = value.trim()
  const match = clean.match(/^(\d{1,2}):([0-5]\d)$/)
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

interface ShiftEndForm {
  good: string
  reject: string
  runtime: string
  ready: string
  alarm: string
  downtime: string
  notes: string
}

// Najlepsza-mozliwa proba dopasowania odczytow AI ze zdjecia ekranu PLC
// ("Shift Statistics") do pol rozliczenia czasu zmiany. Nazewnictwo etykiet
// rozni sie miedzy automatami, wiec dopasowanie jest po slowach kluczowych -
// operator zawsze widzi i moze poprawic wypelnione pole przed zapisaniem.
function parsePlcDurationToMin(value: string): number | null {
  const v = value.trim().toUpperCase()
  const colon = v.match(/^(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/)
  if (colon) return Number(colon[1]) * 60 + Number(colon[2])
  const h = v.match(/(\d+)\s*H/)
  const m = v.match(/(\d+)\s*M\b/)
  const s = v.match(/(\d+)\s*S\b/)
  if (!h && !m && !s) return null
  const hours = h ? Number(h[1]) : 0
  const mins = m ? Number(m[1]) : 0
  const secs = s ? Number(s[1]) : 0
  return hours * 60 + mins + Math.round(secs / 60)
}

type PlcTimeField = 'runtime' | 'ready' | 'alarm' | 'downtime'

function matchPlcTimeField(label: string): PlcTimeField | null {
  const l = label.toUpperCase()
  if (l.includes('ALARM') || l.includes('FAULT')) return 'alarm'
  if (l.includes('STANDBY') || l.includes('READY') || l.includes('IDLE')) return 'ready'
  if (l.includes('DOWNTIME') || l.includes('STOP')) return 'downtime'
  if (l.includes('RUN')) return 'runtime'
  return null
}

// Liczniki produkcji z ekranu PLC: "GOOD" -> dobre sztuki, "SCRAP" -> odrzut.
// Etykiety stacji (np. "ST 15 DRIP CHAMBER RIGHT") nie zawieraja tych slow,
// wiec nie zostana bledne dopasowane.
type PlcCountField = 'good' | 'reject'

function matchPlcCountField(label: string): PlcCountField | null {
  const l = label.toUpperCase()
  if (/\bGOOD\b/.test(l)) return 'good'
  if (l.includes('SCRAP') || l.includes('REJECT') || /\bNOK\b/.test(l)) return 'reject'
  return null
}

function parsePlcCount(value: string): number | null {
  const v = value.trim()
  if (v.includes('%')) return null
  const digits = v.replace(/[\s,.]/g, '')
  return /^\d+$/.test(digits) ? Number(digits) : null
}

function hourlyRate(pieces: number, runtimeMin: number) {
  return runtimeMin > 0 ? Math.round(pieces / runtimeMin * 60) : 0
}

function rejectPct(good: number, reject: number) {
  return good + reject > 0 ? Math.round(reject / (good + reject) * 1000) / 10 : 0
}

function isSelectableOperator(profile: Profile | null | undefined) {
  return !!profile && (profile.role === 'operator' || (profile.operator_manager_access && profile.role === 'manager' && profile.operator_line !== 'sa')) && profile.is_active !== false && !profile.deleted_at
}

// Godziny poszczególnych zmian
export default function OperatorShift() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { profile } = useAuthStore()
  const { activeShift, activeMachine, startShift, endShift, reopenShift, isLoading } = useShiftStore()
  const production = useIsProProduction(activeShift?.id, activeShift?.machine_id,
    activeShift ? getShiftStartAt(activeShift.shift_date, activeShift.shift_type).toISOString() : undefined)
  const closedGood = production.segments.filter(s => s.ended_at).reduce((n, s) => n + (s.final_good ?? 0), 0)
  const closedReject = production.segments.filter(s => s.ended_at).reduce((n, s) => n + (s.final_reject ?? 0), 0)
  const [machines, setMachines]     = useState<Machine[]>([])
  const [operators, setOperators]   = useState<Profile[]>([])
  const [assortments, setAssortments] = useState<Assortment[]>([])
  const [selectedMachine, setSelectedMachine] = useState('')
  const [selectedShift,   setSelectedShift]   = useState<ShiftType>('I')
  const [selectedOp2,     setSelectedOp2]     = useState('')
  const [error, setError] = useState('')
  const [restorableShift, setRestorableShift] = useState<ExistingShift | null>(null)

  // Komora IS PRO na magazyn (migracja 101) - osobna praca bez zlecenia i raportów godzinowych.
  const chamberMachineIds = useChamberMachineIds()
  const [product, setProduct] = useState<'is_pro' | 'chamber'>('is_pro')
  const [chamberRun, setChamberRun] = useState<ChamberRun | null>(null)
  const [chamberBusy, setChamberBusy] = useState(false)
  const chamberAvailable = chamberMachineIds.includes(selectedMachine)
  const chamberSelected = chamberAvailable && product === 'chamber'

  // Zlecenia
  const [orders,         setOrders]         = useState<ProductionOrder[]>([])
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [showNewOrder,   setShowNewOrder]   = useState(false)
  const [newOrderNumber, setNewOrderNumber] = useState('')
  const [newOrderTarget, setNewOrderTarget] = useState('')
  const [newOrderAssortment, setNewOrderAssortment] = useState('')
  const [newOrderNotes,  setNewOrderNotes]  = useState('')

  // Ostrzeżenie przy kończeniu zmiany
  const [showEndWarning, setShowEndWarning] = useState(false)
  const [endConfirmText, setEndConfirmText] = useState('')
  const [missingHours,   setMissingHours]   = useState<number[]>([])
  const [shiftReports,   setShiftReports]   = useState<HourlyReport[]>([])
  const productionHoursFor = (reports: HourlyReport[]) => activeShift && production.segments.length
    ? isProPlannedHours(SHIFT_HOURS[activeShift.shift_type].map(hour => {
      const end = getReportBlockEndAt(activeShift.shift_date, activeShift.shift_type, hour).getTime()
      return { hour, start: end - 3600000, end }
    }), production.segments, production.changeovers, reports)
    : null
  const plannedProductionHours = productionHoursFor(shiftReports)
  const [earlyEndRequested, setEarlyEndRequested] = useState(false)
  const [earlyEndReason,    setEarlyEndReason]    = useState('')
  const [countDifferenceConfirmed, setCountDifferenceConfirmed] = useState(false)
  const [timesFromPhoto,    setTimesFromPhoto]    = useState(false)
  const EARLY_END_MIN_REASON_LENGTH = 15
  const [endForm, setEndForm] = useState<ShiftEndForm>({
    good: '0',
    reject: '0',
    runtime: '00:00',
    ready: '00:00',
    alarm: '00:00',
    downtime: '00:00',
    notes: ''
  })
  const reportsRequestSeq = useRef(0)

  useEffect(() => {
    // Operator widzi tylko maszyny swojej linii (IS PRO albo Bezpieczna Igła).
    getMachines().then(({ data }) => { if (data) setMachines((data as Machine[]).filter(m => machineLine(m) === profileLine(profile))) })
    getProfiles().then(({ data }) => {
      if (data) setOperators((data as Profile[]).filter(isSelectableOperator))
    })
    if (ORDERS_ENABLED) {
      supabase.from('assortments').select('*').eq('is_active', true).order('sort_order')
        .then(({ data }) => { if (data) setAssortments(data as Assortment[]) })
    }
    const h = new Date().getHours()
    if (h >= 6 && h < 14) setSelectedShift('I')
    else if (h >= 14 && h < 22) setSelectedShift('II')
    else setSelectedShift('III')
  }, [])

  useEffect(() => {
    if (!profile || chamberMachineIds.length === 0) return
    fetchCurrentRun({ operatorId: profile.id }).then(setChamberRun).catch(() => undefined)
  }, [profile?.id, chamberMachineIds.length])

  useEffect(() => {
    if (ORDERS_ENABLED && selectedMachine) loadOrders(selectedMachine)
  }, [selectedMachine])

  useEffect(() => {
    setRestorableShift(null)
  }, [selectedMachine, selectedShift])

  useEffect(() => {
    if (!activeShift) return

    loadShiftReports()
    const channel = supabase
      .channel(`operator-shift-summary-${activeShift.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'hourly_reports',
        filter: `shift_id=eq.${activeShift.id}`
      }, loadShiftReports)
      .subscribe()
    const refreshOnFocus = () => {
      if (document.visibilityState === 'visible') loadShiftReports()
    }
    window.addEventListener('is-pro-updated', loadShiftReports)
    window.addEventListener('focus', loadShiftReports)
    document.addEventListener('visibilitychange', refreshOnFocus)

    return () => {
      window.removeEventListener('is-pro-updated', loadShiftReports)
      window.removeEventListener('focus', loadShiftReports)
      document.removeEventListener('visibilitychange', refreshOnFocus)
      supabase.removeChannel(channel)
    }
  }, [activeShift?.id])

  const loadShiftReports = async () => {
    if (!activeShift) return []
    const requestId = ++reportsRequestSeq.current
    const shiftId = activeShift.id
    const { data, error } = await supabase
      .from('hourly_reports')
      .select('*')
      .eq('shift_id', shiftId)
      .is('deleted_at', null)
      .order('hour_start')
    if (error || requestId !== reportsRequestSeq.current) return shiftReports
    const list = (data ?? []) as HourlyReport[]
    setShiftReports(list)
    return list
  }

  const loadOrders = async (machineId: string) => {
    if (!ORDERS_ENABLED) return
    const { data } = await supabase
      .from('production_orders')
      .select('*, assortment:assortments(name)')
      .eq('machine_id', machineId)
      .in('status', ['active','paused'])
      .order('created_at', { ascending: false })
    if (data) setOrders(data as ProductionOrder[])
  }

  const findExistingShift = async () => {
    const shiftDate = getShiftDateForStart(selectedShift)
    const { data, error } = await supabase
      .from('shifts')
      .select('id, ended_at, started_at, shift_date, shift_type')
      .eq('machine_id', selectedMachine)
      .eq('shift_date', shiftDate)
      .eq('shift_type', selectedShift)
      .order('started_at', { ascending: false })
      .limit(20)

    if (error) return { data: null, error }

    const shifts = (data ?? []) as ExistingShift[]
    const activeShift = shifts.find(shift => !shift.ended_at)
    return { data: activeShift ?? shifts[0] ?? null, error: null }
  }

  const handleExistingShiftBlock = (existingShift: ExistingShift) => {
    const canRestore = !!existingShift.ended_at && !isShiftPastAutoClose(existingShift.shift_date, existingShift.shift_type)
    if (canRestore) setRestorableShift(existingShift)
    else setRestorableShift(null)

    setError(existingShift.ended_at
      ? canRestore
        ? 'Ta zmiana byla juz uruchomiona na tej maszynie. Nie mozna rozpoczac jej drugi raz.'
        : 'Ta zmiana byla juz uruchomiona i minal czas na jej przywrocenie. Kierownik musi usunac bledny rekord albo skorygowac zmiane.'
      : 'Ta zmiana jest juz aktywna na tej maszynie. Najpierw zakoncz obecna zmiane albo wybierz inna maszyne.')
  }

  // Właściwy start — po potwierdzeniu
  const doStart = async () => {
    if (!selectedMachine) { setError('Wybierz maszynę'); return }
    if (ORDERS_ENABLED && !selectedOrderId && !showNewOrder) { setError('Wybierz zlecenie produkcyjne lub utworz nowe'); return }
    if (ORDERS_ENABLED && showNewOrder && !newOrderNumber) { setError('Wpisz numer zlecenia'); return }
    setError('')
    const { data: existingShift } = await findExistingShift()
    if (existingShift) {
      handleExistingShiftBlock(existingShift)
      return
    }
    let orderId = selectedOrderId
    if (ORDERS_ENABLED && showNewOrder && newOrderNumber) {
      await supabase
        .from('production_orders')
        .update({ status: 'paused', paused_at: new Date().toISOString() })
        .eq('machine_id', selectedMachine)
        .eq('status', 'active')
      const { data, error: orderError } = await supabase
        .from('production_orders').insert({
          order_number: newOrderNumber,
          machine_id: selectedMachine,
          target_qty: parseInt(newOrderTarget) || 0,
          assortment_id: newOrderAssortment || null,
          status: 'active',
          created_by: profile?.id,
          notes: newOrderNotes || null
        }).select().single()
      if (orderError) { setError('Błąd tworzenia zlecenia: ' + orderError.message); return }
      orderId = data.id
    } else if (ORDERS_ENABLED && orderId) {
      await supabase
        .from('production_orders')
        .update({ status: 'paused', paused_at: new Date().toISOString() })
        .eq('machine_id', selectedMachine)
        .eq('status', 'active')
        .neq('id', orderId)
      await supabase.from('production_orders').update({ status: 'active', paused_at: null }).eq('id', orderId)
    }
    const { error: shiftError } = await startShift(selectedMachine, selectedShift, selectedOp2 || undefined)
    if (shiftError) { setError(shiftError); return }
    navigate('/operator/report')
  }

  const startChambers = async () => {
    setChamberBusy(true)
    setError('')
    const { error: runError } = await supabase.rpc('chamber_run_start', { p_machine: selectedMachine, p_shift: selectedShift })
    setChamberBusy(false)
    if (runError) { setError(runError.message); return }
    navigate('/operator/chambers')
  }

  // Na automacie trwa montaż komór: zmiana IS PRO może ruszyć dopiero po jego zakończeniu.
  const chamberBlocks = async () => {
    if (!chamberAvailable) return false
    try {
      if (!await fetchCurrentRun({ machineId: selectedMachine })) return false
      setError('Na tym automacie trwa produkcja komory na magazyn. Najpierw zakończ ją na ekranie „Komora na magazyn”.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się sprawdzić automatu.')
    }
    return true
  }

  // Sprawdź przed startem czy zmiana z raportami już istnieje
  const handleStart = async () => {
    if (!selectedMachine) { setError('Wybierz maszynę'); return }
    if (chamberSelected) { await startChambers(); return }
    setError('')
    if (await chamberBlocks()) return
    const { data: existingShift } = await findExistingShift()
    if (existingShift) {
      handleExistingShiftBlock(existingShift)
      return
    }
    doStart()
  }

  const handleReopenShift = async () => {
    if (!restorableShift) return
    setError('')
    if (await chamberBlocks()) return
    const { error: reopenError } = await reopenShift(restorableShift.id, selectedOp2 || undefined)
    if (reopenError) {
      setError('Nie udalo sie przywrocic zmiany: ' + reopenError)
      return
    }
    setRestorableShift(null)
    navigate('/operator/report')
  }

  // Sprawdź brakujące godziny przed zakończeniem zmiany
  const handleEndRequest = async () => {
    if (!activeShift) return
    // WYMOG: przed zamknieciem zmiany musza byc dodane zdjecia statystyk
    // obu modulow automatu. Blokujemy juz na etapie otwierania okna zamkniecia
    // - dzieki temu operator najpierw robi zdjecia (z ktorych i tak podpowiadamy
    // produkcje/odrzut/czasy), a dopiero potem wypelnia rozliczenie.
    const photos = await fetchShiftStatPhotos(activeShift.id)
    const presentModules = new Set(photos.map(p => p.module_key).filter(Boolean))
    const missingPhotoModules = SHIFT_STAT_MODULES.filter(m => !presentModules.has(m.key))
    if (missingPhotoModules.length > 0) {
      setError(
        `Aby zamknac zmiane, dodaj zdjecie statystyk dla: ${missingPhotoModules.map(m => m.label).join(' oraz ')}. ` +
        `Karta „Zdjecia statystyk zmianowych automatu" znajduje sie ponizej.`
      )
      document.querySelector('[data-shift-stats-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    const latestReports = await loadShiftReports()
    const reportedHours = latestReports.filter(r => !r.is_segment_close).map(r => r.hour_start)
    const shiftHours = productionHoursFor(latestReports) ?? SHIFT_HOURS[activeShift.shift_type as ShiftType]
    // Wszystkie zaplanowane godziny zmiany bez wpisu - rowniez te, ktorych okno wpisu
    // jeszcze sie nie otworzylo (np. ostatni blok otwiera sie dopiero 10 min przed koncem
    // zmiany). Bez tego operator mogl zamknac zmiane tuz przed otwarciem ostatniego bloku
    // i bezpowrotnie stracic ten wpis.
    const missing = shiftHours.filter(h => !reportedHours.includes(h))
    const good = latestReports.reduce((s, r) => s + r.good_count, 0)
    const reject = latestReports.reduce((s, r) => s + r.reject_count, 0)
    setMissingHours(missing)
    const hadSavedTimes = activeShift.summary_runtime_min != null
    setEndForm({
      good: String(good),
      reject: String(reject),
      runtime: activeShift.summary_runtime_min != null ? minsToHHMM(activeShift.summary_runtime_min) : '00:00',
      ready: activeShift.summary_ready_min != null ? minsToHHMM(activeShift.summary_ready_min) : '00:00',
      alarm: activeShift.summary_alarm_min != null ? minsToHHMM(activeShift.summary_alarm_min) : '00:00',
      downtime: activeShift.summary_downtime_min != null ? minsToHHMM(activeShift.summary_downtime_min) : '00:00',
      notes: activeShift.notes ?? ''
    })
    setEndConfirmText('')
    setCountDifferenceConfirmed(false)
    setEarlyEndRequested(false)
    setEarlyEndReason('')
    setTimesFromPhoto(false)
    setShowEndWarning(true)
    // Zmiana nie ma jeszcze zapisanego rozliczenia czasu - sprobuj wypelnic
    // je z ostatniego odczytanego zdjecia ekranu PLC ("Shift Statistics"),
    // zeby operator nie musial przepisywac tych samych liczb recznie.
    if (!hadSavedTimes) void prefillTimesFromPlcPhoto(activeShift.id)
  }

  const prefillTimesFromPlcPhoto = async (shiftId: string) => {
    const photos = await fetchShiftStatPhotos(shiftId)
    const latestDone = photos.find(p => p.ocr_status === 'done')
    if (!latestDone) return
    const readings = await fetchShiftStatReadings(latestDone.id)
    const patch: Partial<Record<PlcTimeField, string>> = {}
    const counts: Partial<Record<PlcCountField, number>> = {}
    for (const reading of readings) {
      const value = reading.corrected_value ?? reading.metric_value
      const timeField = matchPlcTimeField(reading.metric_label)
      if (timeField && patch[timeField] === undefined) {
        const mins = parsePlcDurationToMin(value)
        if (mins != null) patch[timeField] = minsToHHMM(mins)
        continue
      }
      const countField = matchPlcCountField(reading.metric_label)
      if (countField && counts[countField] === undefined) {
        const count = parsePlcCount(value)
        if (count != null) counts[countField] = count
      }
    }
    if (Object.keys(patch).length === 0 && Object.keys(counts).length === 0) return
    // Zdjęcie nie określa zakresu licznika po zmianie asortymentu.
    // Dla produkcji z segmentami zachowujemy sumę raportów.
    // Operator widzi wypelnione pola i moze je poprawic przed zapisem.
    setEndForm(prev => ({
      ...prev,
      good: production.segments.length ? prev.good : counts.good !== undefined ? String(counts.good) : prev.good,
      reject: production.segments.length ? prev.reject : counts.reject !== undefined ? String(counts.reject) : prev.reject,
      runtime: prev.runtime === '00:00' ? (patch.runtime ?? prev.runtime) : prev.runtime,
      ready: prev.ready === '00:00' ? (patch.ready ?? prev.ready) : prev.ready,
      alarm: prev.alarm === '00:00' ? (patch.alarm ?? prev.alarm) : prev.alarm,
      downtime: prev.downtime === '00:00' ? (patch.downtime ?? prev.downtime) : prev.downtime
    }))
    setTimesFromPhoto(true)
  }

  // Operator wpisal ostatni zaplanowany blok godzinowy w Report.tsx - od razu
  // pokaz okno rozliczenia koncowego, zamiast wymagac recznego wejscia i klikniecia
  // "Zakoncz zmiane".
  useEffect(() => {
    if (searchParams.get('openEndSummary') !== '1') return
    if (!activeShift || activeShift.ended_at) return
    setSearchParams(prev => { const next = new URLSearchParams(prev); next.delete('openEndSummary'); return next }, { replace: true })
    void handleEndRequest()
  }, [activeShift?.id, searchParams])

  const handleEndConfirm = async () => {
    if (missingHours.length > 0) {
      if (!earlyEndRequested) {
        setError('Nie mozna zakonczyc zmiany, dopoki brakuje raportow godzinowych. Jesli to zamierzone (np. awaria na reszte zmiany), zaznacz opcje zakonczenia przedwczesnego i podaj powod.')
        return
      }
      if (earlyEndReason.trim().length < EARLY_END_MIN_REASON_LENGTH) {
        setError(`Podaj konkretny powod zakonczenia przedwczesnego (min. ${EARLY_END_MIN_REASON_LENGTH} znakow) - to trafi do raportow kierownika.`)
        return
      }
    }
    if (endConfirmText.trim().toUpperCase() !== 'ZAMKNIJ') {
      setError('Aby zakończyć zmianę, wpisz ZAMKNIJ w oknie potwierdzenia.')
      return
    }
    if (production.loading || production.error) { setError('Nie można potwierdzić asortymentów. Odśwież ekran.'); return }
    const runtime = parseHHMM(endForm.runtime)
    const ready = parseHHMM(endForm.ready)
    const alarm = parseHHMM(endForm.alarm)
    const downtime = parseHHMM(endForm.downtime)
    if ([runtime, ready, alarm, downtime].some(value => value === null)) {
      setError('Czasy wpisz w formacie GG:MM, np. 07:35.')
      return
    }
    const good = parseShiftEndCount(endForm.good)
    const reject = parseShiftEndCount(endForm.reject)
    if (good === null || reject === null) { setError('Wpisz nieujemne, całkowite liczby sztuk.'); return }
    // The database accepts whole-shift totals and subtracts closed segments itself.
    const latestReports = await loadShiftReports()
    const recordedGood = latestReports.reduce((n, r) => n + r.good_count, 0)
    const recordedReject = latestReports.reduce((n, r) => n + r.reject_count, 0)
    if (production.segments.length && !production.active && (good !== recordedGood || reject !== recordedReject)) {
      setError('Wszystkie asortymenty są zamknięte. Wynik musi odpowiadać zapisanym raportom; korektę zgłoś kierownikowi.'); return
    }
    if (good < Math.max(recordedGood, closedGood) || reject < Math.max(recordedReject, closedReject)) {
      setError('Wynik całej zmiany nie może być mniejszy od zapisanej produkcji. Błędne raporty musi najpierw skorygować kierownik.'); return
    }
    if ((good !== recordedGood || reject !== recordedReject) && (!countDifferenceConfirmed || endForm.notes.trim().length < 15)) {
      setError('Wynik różni się od raportów. Sprawdź różnicę, potwierdź dodatkowe sztuki i opisz przyczynę (minimum 15 znaków).'); return
    }
    const totalTime = (runtime ?? 0) + (ready ?? 0) + (alarm ?? 0) + (downtime ?? 0)
    const expected = TARGET_PER_SHIFT
    const lowResult = expected > 0 && good < Math.round(expected * 0.85)
    const highReject = rejectPct(good, reject) > 5
    if (totalTime <= 0) {
      setError('Wpisz rozliczenie czasu zmiany. Suma czasu nie moze wynosic 00:00.')
      return
    }
    if ((lowResult || highReject) && !endForm.notes.trim()) {
      setError('Dopisz uwagi do zmiany, bo wynik jest slaby albo odrzut przekracza 5%.')
      return
    }
    setShowEndWarning(false)
    setEndConfirmText('')
    const isEarlyEnd = missingHours.length > 0 && earlyEndRequested
    const missingHoursLabel = missingHours.map(formatHourBlock).join(', ')
    const earlyEndNote = isEarlyEnd
      ? `[ZAKONCZENIE PRZEDWCZESNE] Powod: ${earlyEndReason.trim()}. Brakujace bloki: ${missingHoursLabel}.`
      : null
    const combinedNotes = [earlyEndNote, endForm.notes.trim() || null].filter(Boolean).join('\n') || null
    const { error: endError } = await endShift({
      summary_good_count: good,
      summary_reject_count: reject,
      summary_runtime_min: runtime ?? 0,
      summary_ready_min: ready ?? 0,
      summary_alarm_min: alarm ?? 0,
      summary_downtime_min: downtime ?? 0,
      summary_notes: combinedNotes,
      ended_early: isEarlyEnd,
      early_end_reason: isEarlyEnd ? earlyEndReason.trim() : null
    })
    if (endError) setError('Nie udało się zakończyć zmiany: ' + endError)
  }

  // ── ACTIVE SHIFT VIEW ────────────────────────────────────────────────────
  const activeShiftHours = plannedProductionHours ?? (activeShift ? SHIFT_HOURS[activeShift.shift_type as ShiftType] : [])
  const reportedHours = shiftReports.filter(r => !r.is_segment_close).map(r => r.hour_start)
  const openHours = activeShift
    ? activeShiftHours.filter(h => canEnterHourlyReport(activeShift.shift_date, activeShift.shift_type, h))
    : []
  const missingOpenHours = activeShiftHours.filter(h => openHours.includes(h) && !reportedHours.includes(h))
  const nextPendingHour = activeShiftHours.find(h => !reportedHours.includes(h))
  const nextPendingOpenAt = activeShift && nextPendingHour !== undefined
    ? getReportEntryOpenAt(activeShift.shift_date, activeShift.shift_type, nextPendingHour)
    : null
  const totalGood = shiftReports.reduce((s, r) => s + r.good_count, 0)
  const totalReject = shiftReports.reduce((s, r) => s + r.reject_count, 0)
  const totalExpected = TARGET_PER_SHIFT
  const shiftRejectPct = rejectPct(totalGood, totalReject)
  const avgEff = shiftReports.length && activeMachine
    ? Math.round(totalGood / totalExpected * 100)
    : 0
  const completedHours = activeShiftHours.filter(h => reportedHours.includes(h)).length
  const completePct = activeShiftHours.length
    ? Math.round(completedHours / activeShiftHours.length * 100)
    : 0
  const shiftEndAt = activeShift ? getShiftEndAt(activeShift.shift_date, activeShift.shift_type) : null
  const autoCloseAt = activeShift ? getShiftAutoCloseAt(activeShift.shift_date, activeShift.shift_type) : null
  const shiftOperator1 = activeShift?.operator_1?.full_name ?? profile?.full_name ?? 'Operator 1'
  const shiftOperator2 = activeShift?.operator_2?.full_name ?? null
  const endFormGood = parseShiftEndCount(endForm.good) ?? 0
  const endFormReject = parseShiftEndCount(endForm.reject) ?? 0
  const endGoodDifference = endFormGood - totalGood
  const endRejectDifference = endFormReject - totalReject
  const endFormRejectPct = rejectPct(endFormGood, endFormReject)
  const endFormRuntime = parseHHMM(endForm.runtime) ?? 0
  const endFormReady = parseHHMM(endForm.ready) ?? 0
  const endFormAlarm = parseHHMM(endForm.alarm) ?? 0
  const endFormDowntime = parseHHMM(endForm.downtime) ?? 0
  const endFormTotalTime = endFormRuntime + endFormReady + endFormAlarm + endFormDowntime
  const endFormMachineRate = hourlyRate(endFormGood + endFormReject, endFormRuntime)
  const endExpected = TARGET_PER_SHIFT
  const endEff = endExpected > 0 ? Math.round(endFormGood / endExpected * 100) : 0
  const endNeedsNotes = (endExpected > 0 && endFormGood < Math.round(endExpected * 0.85)) || endFormRejectPct > 5

  if (activeShift && !activeShift.ended_at && activeMachine) {
    return (
      <div className="mx-auto w-full max-w-2xl">
        <div className="mb-4 sm:mb-6">
          <h1 className="text-xl sm:text-2xl font-bold text-white">Moja zmiana</h1>
          <p className="text-sm sm:text-base text-navy-400 mt-1">Aktywna zmiana produkcyjna</p>
        </div>

        <IsProProduction shift={activeShift} reports={shiftReports} />
        {/* Ostrzeżenie przy kończeniu */}
        {showEndWarning && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.9)', backdropFilter: 'blur(8px)' }}>
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border-2 border-amber-500/50 bg-navy-800 p-6">
              <div className="flex items-center gap-2 mb-2">
                <h2 className="text-xl font-bold text-amber-400">Potwierdz zakonczenie zmiany</h2>
                {missingHours.length > 0 && earlyEndRequested && (
                  <span className="rounded-full border border-amber-500/50 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-300">
                    Zakonczenie przedwczesne
                  </span>
                )}
              </div>
              <p className="text-navy-300 text-sm mb-4">
                Zamkniesz aktywna zmiane na maszynie {activeMachine.name}. Po zamknieciu operator nie bedzie juz wpisywal wynikow w tej zmianie.
              </p>
              {production.segments.length > 0 && <p className="mb-4 text-sm text-amber-300">Wpisz wynik całej zmiany, łącznie ze wszystkimi asortymentami. Wynik zawiera już poprzednie asortymenty ({closedGood.toLocaleString('pl-PL')} dobrych szt.).</p>}
              {missingHours.length > 0 ? (
                <>
                  <p className="text-red-300 text-sm font-semibold mb-4">
                    Nie mozna zamknac zmiany, bo brakuje raportow za nastepujace godziny:
                  </p>
                  <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 mb-4">
                    {missingHours.map(h => {
                      const canEnter = activeShift && canEnterHourlyReport(activeShift.shift_date, activeShift.shift_type, h)
                      const opensAt = activeShift ? getReportEntryOpenAt(activeShift.shift_date, activeShift.shift_type, h) : null
                      return (
                        <div key={h} className="text-amber-400 font-mono text-sm">
                          - {String(h).padStart(2,'0')}:00 - {String((h+1)%24).padStart(2,'0')}:00
                          {!canEnter && opensAt && (
                            <span className="text-navy-400"> (blok otworzy sie o {opensAt.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })})</span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </>
              ) : (
                <div className="bg-green-500/10 border border-green-500/25 rounded-xl p-3 mb-4 text-sm font-semibold text-green-300">
                  Wszystkie raporty godzinowe sa uzupelnione.
                </div>
              )}

              {missingHours.length > 0 && (
                <div className={cn(
                  'mb-4 rounded-xl border-2 p-4',
                  earlyEndRequested ? 'border-amber-500/60 bg-amber-500/10' : 'border-navy-700 bg-navy-900'
                )}>
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={earlyEndRequested}
                      onChange={e => { setEarlyEndRequested(e.target.checked); setError('') }}
                      className="mt-0.5 w-5 h-5 rounded accent-amber-500"
                    />
                    <span>
                      <span className="block text-sm font-bold text-amber-300">Zakoncz zmiane przedwczesnie</span>
                      <span className="block text-xs text-navy-400 mt-0.5">
                        Uzyj tylko gdy dalsza produkcja w tej zmianie jest niemozliwa (np. trwala awaria, koniec zlecenia).
                        Zmiana zostanie oznaczona jako <span className="font-semibold text-amber-300">zakonczona przedwczesnie</span> wraz z podanym powodem
                        i brakujacymi blokami - bedzie to widoczne dla kierownika w raportach.
                      </span>
                    </span>
                  </label>

                  {earlyEndRequested && (
                    <div className="mt-3">
                      <label className="label">Powod zakonczenia przedwczesnego *</label>
                      <textarea
                        value={earlyEndReason}
                        onChange={e => { setEarlyEndReason(e.target.value); setError('') }}
                        rows={3}
                        placeholder="Np. Awaria napedu glownego, brak mozliwosci naprawy do konca zmiany, UR przejmuje maszyne."
                        className="input mt-1 text-sm resize-none"
                      />
                      <div className={cn(
                        'text-xs mt-1',
                        earlyEndReason.trim().length < EARLY_END_MIN_REASON_LENGTH ? 'text-red-300' : 'text-green-400'
                      )}>
                        {earlyEndReason.trim().length}/{EARLY_END_MIN_REASON_LENGTH} znakow minimum
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="mb-5 rounded-xl border border-navy-700 bg-navy-900 p-4">
                <div className="mb-3">
                  <div className="text-sm font-bold text-white">Rozliczenie koncowe zmiany</div>
                  <div className="text-xs text-navy-400">Produkcja i odrzut sa podpowiedziane z wpisow godzinowych. Czasy wpisujesz dopiero tutaj.</div>
                  {timesFromPhoto && (
                    <div className="mt-1.5 text-xs text-brand">
                      {production.segments.length ? 'Czasy podpowiedziane ze zdjęcia. Produkcja i odrzut pozostają sumą raportów — zdjęcie może pokazywać inny zakres licznika.' : 'Dane podpowiedziane ze zdjęcia ekranu automatu — sprawdź i popraw, jeśli trzeba.'}
                    </div>
                  )}
                </div>
                <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg bg-navy-800 p-3">
                    <div className="text-xs text-navy-400">Wynik</div>
                    <div className={cn('font-mono text-lg font-bold', efficiencyColor(endEff))}>{endEff || '-'}{endEff ? '%' : ''}</div>
                  </div>
                  <div className="rounded-lg bg-navy-800 p-3">
                    <div className="text-xs text-navy-400">Odrzut</div>
                    <div className={cn('font-mono text-lg font-bold', endFormRejectPct > 5 ? 'text-red-400' : 'text-green-400')}>{endFormRejectPct}%</div>
                  </div>
                  <div className="rounded-lg bg-navy-800 p-3">
                    <div className="text-xs text-navy-400">Czas razem</div>
                    <div className={cn('font-mono text-lg font-bold', endFormTotalTime > 0 ? 'text-cyan-300' : 'text-red-300')}>{minsToHHMM(endFormTotalTime)}</div>
                  </div>
                  <div className="rounded-lg bg-navy-800 p-3">
                    <div className="text-xs text-navy-400">Wyd. maszyny</div>
                    <div className="font-mono text-lg font-bold text-cyan-300">{endFormMachineRate ? endFormMachineRate.toLocaleString('pl-PL') : '-'}</div>
                  </div>
                </div>
                <div className="mb-4 rounded-lg border border-navy-700 p-3 text-sm text-navy-200">
                  <div>Suma zapisanych raportów: <strong>{totalGood.toLocaleString('pl-PL')}</strong> dobrych / <strong>{totalReject.toLocaleString('pl-PL')}</strong> odrzutu.</div>
                  <div>Wynik do zapisania: <strong>{endFormGood.toLocaleString('pl-PL')}</strong> dobrych / <strong>{endFormReject.toLocaleString('pl-PL')}</strong> odrzutu.</div>
                  {(endGoodDifference !== 0 || endRejectDifference !== 0) && <div role="alert" className="mt-2 text-amber-300">
                    <div>Różnica: {endGoodDifference > 0 ? '+' : ''}{endGoodDifference.toLocaleString('pl-PL')} dobrych / {endRejectDifference > 0 ? '+' : ''}{endRejectDifference.toLocaleString('pl-PL')} odrzutu. Dodatnie różnice zostaną dopisane jako „Koniec zmiany”.</div>
                    <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={countDifferenceConfirmed} onChange={e => setCountDifferenceConfirmed(e.target.checked)} />Potwierdzam dodatkowe sztuki poza raportami. Wynik obejmuje wszystkie asortymenty, a przyczynę różnicy opisuję w uwagach.</label>
                  </div>}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label>
                    <span className="label">Dobre sztuki — cała zmiana</span>
                    <input
                      type="number"
                      min="0"
                      disabled={production.segments.length > 0 && !production.active} aria-label="Dobre sztuki — cała zmiana" value={endForm.good}
                      onChange={e => { setCountDifferenceConfirmed(false); setEndForm(prev => ({ ...prev, good: e.target.value })) }}
                      className="input mt-1 font-mono"
                    />
                  </label>
                  <label>
                    <span className="label">Odrzut — cała zmiana</span>
                    <input
                      type="number"
                      min="0"
                      disabled={production.segments.length > 0 && !production.active} aria-label="Odrzut — cała zmiana" value={endForm.reject}
                      onChange={e => { setCountDifferenceConfirmed(false); setEndForm(prev => ({ ...prev, reject: e.target.value })) }}
                      className="input mt-1 font-mono"
                    />
                  </label>
                  <TimeInput
                    label="Czas pracy"
                    value={endForm.runtime}
                    onChange={value => setEndForm(prev => ({ ...prev, runtime: value }))}
                    compact
                    showDelta={false}
                  />
                  <TimeInput
                    label="Gotowosc"
                    value={endForm.ready}
                    onChange={value => setEndForm(prev => ({ ...prev, ready: value }))}
                    compact
                    showDelta={false}
                  />
                  <TimeInput
                    label="Alarm"
                    value={endForm.alarm}
                    onChange={value => setEndForm(prev => ({ ...prev, alarm: value }))}
                    compact
                    showDelta={false}
                  />
                  <TimeInput
                    label="Postoj / awaria"
                    value={endForm.downtime}
                    onChange={value => setEndForm(prev => ({ ...prev, downtime: value }))}
                    compact
                    showDelta={false}
                  />
                </div>
                <label className="mt-3 block">
                  <span className="label">Uwagi do zmiany</span>
                  <textarea
                    value={endForm.notes}
                    onChange={e => setEndForm(prev => ({ ...prev, notes: e.target.value }))}
                    className="input mt-1 min-h-[88px]"
                    placeholder="Np. przyczyna slabszej pracy, szkolenie, problem na stacji..."
                  />
                  {endNeedsNotes && !endForm.notes.trim() && (
                    <div className="mt-2 text-xs font-semibold text-red-300">
                      Uwagi sa wymagane, bo wynik jest niski albo odrzut przekracza 5%.
                    </div>
                  )}
                </label>
              </div>
              <label className="block mb-5">
                <span className="label">Wpisz ZAMKNIJ, aby potwierdzic</span>
                <input
                  value={endConfirmText}
                  onChange={e => setEndConfirmText(e.target.value)}
                  className="input mt-1 font-mono uppercase"
                  placeholder="ZAMKNIJ"
                  autoFocus
                />
              </label>
              <div className="flex flex-col gap-3 sm:flex-row">
                <button
                  onClick={() => { setShowEndWarning(false); setEndConfirmText(''); setEarlyEndRequested(false); setEarlyEndReason('') }}
                  className="btn-primary flex-1 py-3"
                >
                  Wroc do zmiany
                </button>
                <button
                  onClick={handleEndConfirm}
                  disabled={
                    (missingHours.length > 0 && (!earlyEndRequested || earlyEndReason.trim().length < EARLY_END_MIN_REASON_LENGTH)) ||
                    endConfirmText.trim().toUpperCase() !== 'ZAMKNIJ' ||
                    endFormTotalTime <= 0 ||
                    (endNeedsNotes && !endForm.notes.trim()) ||
                    isLoading
                  }
                  className="btn-danger px-5 py-3 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isLoading
                    ? 'Zamykanie...'
                    : missingHours.length > 0 && earlyEndRequested
                      ? 'Zakoncz zmiane przedwczesnie'
                      : 'Zakoncz zmiane'}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="card mb-4">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-3 h-3 rounded-full bg-green-400 animate-pulse" />
            <span className="text-green-400 font-semibold text-sm">Zmiana aktywna</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 mb-6">
            <div className="bg-navy-900 rounded-xl p-4">
              <div className="label">Maszyna</div>
              <div className="text-xl font-bold text-white">{activeMachine.name}</div>
              <div className="text-xs text-navy-400 mt-1">Wydajnosc: {activeMachine.target_per_hour} szt/h</div>
            </div>
            <div className="bg-navy-900 rounded-xl p-4">
              <div className="label">Zmiana</div>
              <div className="text-xl font-bold text-white">Zmiana {activeShift.shift_type}</div>
              <div className="text-xs text-navy-400 mt-1">{activeShift.shift_date}</div>
            </div>
            <div className="bg-navy-900 rounded-xl p-4 sm:col-span-2">
              <div className="label">Sklad zmiany</div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-navy-700 bg-navy-800 p-3">
                  <div className="text-xs text-navy-400">Operator 1</div>
                  <div className="mt-1 font-bold text-white">{shiftOperator1}</div>
                </div>
                <div className="rounded-lg border border-navy-700 bg-navy-800 p-3">
                  <div className="text-xs text-navy-400">Operator 2</div>
                  <div className={cn('mt-1 font-bold', shiftOperator2 ? 'text-white' : 'text-navy-500')}>
                    {shiftOperator2 ?? 'Nie przypisano'}
                  </div>
                </div>
              </div>
            </div>
            <div className="bg-navy-900 rounded-xl p-4">
              <div className="label">Start</div>
              <div className="text-base font-bold text-white font-mono">
                {new Date(activeShift.started_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
            <div className="bg-navy-900 rounded-xl p-4 sm:col-span-2">
              <div className="label">Automatyczne zamkniecie</div>
              <div className="text-base font-bold text-amber-300 font-mono">
                {autoCloseAt?.toLocaleString('pl-PL', {
                  day: '2-digit',
                  month: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit'
                })}
              </div>
              <div className="text-xs text-navy-400 mt-1">Koniec zmiany + 60 minut na uzupelnienie raportow</div>
            </div>
          </div>
          <div className="mb-6 rounded-xl border border-navy-700 bg-navy-900 p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-bold text-white">Podsumowanie zmiany</div>
                <div className="text-xs text-navy-400">
                  Koniec produkcyjny: {shiftEndAt?.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })} · bufor do {autoCloseAt?.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
              <div className={cn('text-sm font-bold', missingOpenHours.length ? 'text-amber-300' : 'text-green-400')}>
                {completedHours}/{activeShiftHours.length} raportow
              </div>
            </div>
            <div className="h-2 rounded-full bg-navy-700">
              <div className="h-full rounded-full bg-brand" style={{ width: `${completePct}%` }} />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-navy-800 p-3">
                <div className="text-xs text-navy-400">Dobre</div>
                <div className="font-mono text-lg font-bold text-green-400">{totalGood.toLocaleString('pl-PL')}</div>
              </div>
              <div className="rounded-lg bg-navy-800 p-3">
                <div className="text-xs text-navy-400">Odrzut</div>
                <div className={cn('font-mono text-lg font-bold', shiftRejectPct > 5 ? 'text-red-400' : 'text-green-400')}>
                  {totalReject.toLocaleString('pl-PL')} ({shiftRejectPct}%)
                </div>
              </div>
              <div className="rounded-lg bg-navy-800 p-3">
                <div className="text-xs text-navy-400">Cel zmiany</div>
                <div className="font-mono text-lg font-bold text-cyan-300">{totalExpected.toLocaleString('pl-PL')}</div>
              </div>
              <div className="rounded-lg bg-navy-800 p-3">
                <div className="text-xs text-navy-400">Realizacja celu</div>
                <div className="font-mono text-lg font-bold text-white">{avgEff}%</div>
              </div>
            </div>
            <div className="mt-3 rounded-lg border border-blue-500/25 bg-blue-500/10 p-3 text-xs text-blue-200">
              Czasy pracy, gotowosci, alarmow i postojow wpisujesz dopiero przy zakonczeniu zmiany.
            </div>
            {missingOpenHours.length > 0 ? (
              <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                Brakuje otwartych blokow: {missingOpenHours.map(formatHourBlock).join(', ')}
              </div>
            ) : nextPendingHour !== undefined && nextPendingOpenAt ? (
              <div className="mt-3 rounded-lg border border-navy-700 bg-navy-800 p-3 text-xs text-navy-300">
                Nastepny blok {formatHourBlock(nextPendingHour)} bedzie dostepny od {nextPendingOpenAt.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}.
              </div>
            ) : (
              <div className="mt-3 rounded-lg border border-green-500/30 bg-green-500/10 p-3 text-xs font-semibold text-green-300">
                Wszystkie bloki zmiany sa uzupelnione.
              </div>
            )}
          </div>
          <div className="mb-6" data-shift-stats-card>
            <ShiftStatPhotosCard />
          </div>
          {error && (
            <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm font-semibold text-red-300">
              {error}
            </div>
          )}
          <div className="flex flex-col gap-3 sm:flex-row">
            <button onClick={() => navigate('/operator/report')} className="btn-primary flex-1 py-3 text-base">
              ✏️ Wpisz wynik godziny
            </button>
            <button onClick={handleEndRequest} className="btn-danger px-6 py-3">
              Zakończ zmianę
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── START SHIFT VIEW ─────────────────────────────────────────────────────
  return (
    <div className="mx-auto w-full max-w-2xl">
      <div className="mb-4 sm:mb-6">
        <h1 className="text-xl sm:text-2xl font-bold text-white">Rozpocznij zmianę</h1>
        <p className="text-sm sm:text-base text-navy-400 mt-1">Wybierz maszyne i zmiane</p>
      </div>
      <div className="card space-y-5">

        {chamberRun && (
          <button type="button" onClick={() => navigate('/operator/chambers')} className="w-full rounded-xl border border-brand/50 bg-brand/10 p-4 text-left">
            <div className="font-bold text-white">Trwa Twoja praca: Komora IS PRO na magazyn</div>
            <div className="text-sm text-navy-300">Wróć do pojemników</div>
          </button>
        )}

        {/* Maszyna */}
        <div>
          <label className="label">Maszyna</label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {machines.map(m => (
              <button key={m.id} onClick={() => setSelectedMachine(m.id)}
                className={cn('p-4 rounded-xl border-2 text-left transition-all',
                  selectedMachine === m.id ? 'border-brand bg-brand/10 text-white' : 'border-navy-600 bg-navy-900 text-navy-300 hover:border-navy-500')}>
                <div className="text-lg font-bold">🤖 {m.name}</div>
                <div className="text-xs mt-1 opacity-70">Wydajnosc: {m.target_per_hour} szt/h</div>
              </button>
            ))}
          </div>
        </div>

        {chamberAvailable && (
          <div>
            <label className="label">Co produkujesz?</label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {([['is_pro', 'Zestawy IS PRO', 'Zlecenie i raporty godzinowe'], ['chamber', 'Komora IS PRO', 'Półprodukt na magazyn, bez zlecenia']] as const).map(([value, name, hint]) => (
                <button key={value} type="button" aria-pressed={product === value} onClick={() => setProduct(value)}
                  className={cn('p-4 rounded-xl border-2 text-left transition-all',
                    product === value ? 'border-brand bg-brand/10 text-white' : 'border-navy-600 bg-navy-900 text-navy-300 hover:border-navy-500')}>
                  <div className="text-lg font-bold">{name}</div>
                  <div className="text-xs mt-1 opacity-70">{hint}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Zmiana */}
        <div>
          <label className="label">Zmiana</label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['I','II','III'] as ShiftType[]).map(s => (
              <button key={s} onClick={() => setSelectedShift(s)}
                className={cn('p-3 rounded-xl border-2 text-center transition-all',
                  selectedShift === s ? 'border-brand bg-brand/10 text-white' : 'border-navy-600 bg-navy-900 text-navy-300 hover:border-navy-500')}>
                <div className="text-lg font-bold">Zmiana {s}</div>
                <div className="text-xs mt-0.5 opacity-70">{s === 'I' ? '06–14' : s === 'II' ? '14–22' : '22–06'}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Zlecenie */}
        {ORDERS_ENABLED && selectedMachine && (
          <div>
            <label className="label">Zlecenie produkcyjne</label>
            {!showNewOrder ? (
              <div className="space-y-2">
                {orders.length > 0 && (
                  <>
                    <div className="text-xs text-navy-400 mb-2">Wybierz istniejące zlecenie:</div>
                    {orders.map(o => (
                      <button key={o.id} onClick={() => setSelectedOrderId(o.id)}
                        className={cn('w-full p-3 rounded-xl border-2 text-left transition-all',
                          selectedOrderId === o.id ? 'border-brand bg-brand/10' : 'border-navy-600 bg-navy-900 hover:border-navy-500')}>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <div className="font-bold font-mono text-white">{o.order_number}</div>
                            {o.assortment && <div className="text-xs text-brand mt-0.5">{o.assortment.name}</div>}
                            <div className="text-xs text-navy-400 mt-0.5">
                              {o.produced_qty.toLocaleString('pl-PL')} szt
                              {o.target_qty > 0 && ` / ${o.target_qty.toLocaleString('pl-PL')} szt`}
                            </div>
                          </div>
                          <span className={cn('text-xs font-bold sm:text-right', o.status === 'active' ? 'text-green-400' : 'text-amber-400')}>
                            {o.status === 'active' ? '● AKTYWNE' : '⏸ ZAPAUZOWANE'}
                          </span>
                        </div>
                        {o.target_qty > 0 && (
                          <div className="h-1 bg-navy-700 rounded mt-2 overflow-hidden">
                            <div className="h-full bg-brand rounded" style={{ width: `${Math.min(o.produced_qty / o.target_qty * 100, 100)}%` }} />
                          </div>
                        )}
                      </button>
                    ))}
                    <div className="text-xs text-navy-500 text-center py-1">lub</div>
                  </>
                )}
                <button onClick={() => { setShowNewOrder(true); setSelectedOrderId('') }}
                  className="w-full p-3 rounded-xl border-2 border-dashed border-navy-600 text-navy-400 hover:border-brand hover:text-brand transition-all text-sm">
                  + Nowe zlecenie
                </button>
                
              </div>
            ) : (
              <div className="bg-navy-900 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between mb-1">
                  <div className="text-sm font-bold text-white">Nowe zlecenie</div>
                  <button onClick={() => setShowNewOrder(false)} className="text-navy-400 hover:text-white text-xs">Anuluj</button>
                </div>
                <div>
                  <label className="label">Numer zlecenia</label>
                  <input value={newOrderNumber} onChange={e => setNewOrderNumber(e.target.value)}
                    placeholder="Z/01/05/26" className="input font-mono" />
                </div>
                <div>
                  <label className="label">Asortyment</label>
                  <select value={newOrderAssortment} onChange={e => setNewOrderAssortment(e.target.value)} className="input">
                    <option value="">— Wybierz asortyment —</option>
                    {assortments.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Wielkość zlecenia (szt)</label>
                  <input type="number" value={newOrderTarget} onChange={e => setNewOrderTarget(e.target.value)}
                    placeholder="np. 50000" className="input font-bold font-mono" />
                </div>
                <div>
                  <label className="label">Uwagi</label>
                  <input value={newOrderNotes} onChange={e => setNewOrderNotes(e.target.value)}
                    placeholder="Opcjonalnie..." className="input" />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Operatorzy */}
        <div>
          <label className="label">Operator Moduł 1</label>
          <div className="input bg-navy-700 text-navy-300 cursor-not-allowed">{profile?.full_name} (Ty)</div>
        </div>
        {!chamberSelected && <div>
          <label className="label">Operator Moduł 2 <span className="text-navy-500 font-normal normal-case">(opcjonalnie)</span></label>
          <select value={selectedOp2} onChange={e => setSelectedOp2(e.target.value)} className="input">
            <option value="">— Brak drugiego operatora —</option>
            {operators.filter(o => isSelectableOperator(o) && o.id !== profile?.id && profileLine(o) === profileLine(profile)).map(o => (
              <option key={o.id} value={o.id}>{o.full_name}</option>
            ))}
          </select>
        </div>}

        {error && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3 text-red-400 text-sm">
            <div>{error}</div>
            {restorableShift && (
              <button
                type="button"
                onClick={handleReopenShift}
                disabled={isLoading}
                className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-300 transition-all hover:bg-amber-500/20 disabled:opacity-50"
              >
                Przywroc te zmiane
              </button>
            )}
          </div>
        )}

        <button onClick={handleStart} disabled={isLoading || chamberBusy || !selectedMachine} className="btn-primary w-full py-4 text-base">
          {isLoading ? 'Uruchamianie...' : chamberSelected ? '🚀 Rozpocznij: Komora IS PRO' : '🚀 Rozpocznij zmianę'}
        </button>
      </div>
    </div>
  )
}
