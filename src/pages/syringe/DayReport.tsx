import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '@/lib/supabase'
import { cn, getShiftEndAt, getShiftStartAt } from '@/lib/utils'
import { correctedHourlyRate } from '@/lib/dayReportCorrection'
import { rejectPercent } from '@/lib/syringeMetrics'
import { compareSyringeReportLines, syringeReportLine } from '@/lib/syringeReportLayout'
import {
  addDaySummary, emptyDaySummary, machineState, planPercent, sessionEnd, sessionSegments, stopReasons, summarizeSession,
  type DaySession, type DayStop, type DaySummary, type Segment, type SegmentKind
} from '@/lib/syringeDayReport'
import type { SaMachine, ShiftType } from '@/types/database'

// Raport dnia linii strzykawkowych — ten sam układ co Raport dnia IS PRO (pages/manager/DayReport.tsx).

type SessionRow = DaySession & {
  session_date: string
  summary_notes: string | null; early_end_reason?: string | null
  machine?: { id: string; name: string; volume_ml: number | null } | null
  assortment?: { name: string } | null
  operator?: { full_name: string } | null
}
type EntryRow = {
  id: string; session_id: string; recorded_at: string
  good_qty: number; reject_qty: number; notes: string | null
  assortment?: { name: string } | null
}
type StopRow = DayStop & { id: string; text: string }
type FailureRow = { session_id: string; reported_at: string; component_name: string | null; symptoms: string; priority: string }
type QualityRow = { session_id: string; detected_at: string; description: string; affected_qty: number | null }
type HandoverRow = {
  session_id: string; created_at: string; active_issues: string | null; adjustments_made: string | null; unresolved_failures: string | null
  quality_info: string | null; component_status: string | null; recommendations: string | null; comment: string | null
}
type DayData = {
  date: string; machines: SaMachine[]; sessions: SessionRow[]; entries: EntryRow[]
  stops: StopRow[]; failures: FailureRow[]; quality: QualityRow[]; handovers: HandoverRow[]
}
type SessionView = { session: SessionRow; segments: Segment[]; drawn: Segment[]; summary: DaySummary }
type MachineRow = ReturnType<typeof syringeReportLine> & {
  machineId: string; views: SessionView[]
  shifts: Record<ShiftType, DaySummary>; total: DaySummary
}
type DayEvent = { at: number; hour: string; machine: string; operator: string; text: string }

const ALL_SHIFTS: ShiftType[] = ['I', 'II', 'III']
const byShift = <T,>(make: () => T): Record<ShiftType, T> => ({ I: make(), II: make(), III: make() })
const KIND: Record<SegmentKind, { label: string; bar: string; text: string }> = {
  work: { label: 'Praca', bar: 'bg-green-500', text: 'text-green-400' },
  changeover: { label: 'Przezbrojenie', bar: 'bg-cyan-400', text: 'text-cyan-300' },
  stop: { label: 'Postój', bar: 'bg-amber-500', text: 'text-amber-400' }
}

function addDays(date: string, days: number) {
  const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}
function mins(value: number) {
  const rounded = Math.max(0, Math.round(value || 0))
  if (!rounded) return '-'
  const h = Math.floor(rounded / 60), m = rounded % 60
  return h ? `${h}h ${String(m).padStart(2, '0')}min` : `${m}min`
}
const pieces = (value: number) => value.toLocaleString('pl-PL')
const clock = (value: string | number) => new Date(value).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
const pct = (good: number, reject: number) => `${rejectPercent(good, reject).toLocaleString('pl-PL', { maximumFractionDigits: 1 })}%`

async function fetchDay(date: string): Promise<DayData> {
  const [mRes, sRes] = await Promise.all([
    supabase.from('sa_machines').select('*').eq('is_active', true).is('deleted_at', null).order('sort_order'),
    supabase.from('sa_sessions')
      .select('*, machine:sa_machines(id,name,volume_ml), assortment:sa_assortments(name), operator:profiles!sa_sessions_operator_id_fkey(full_name)')
      .eq('session_date', date).order('started_at')
  ])
  if (mRes.error || sRes.error) throw new Error((mRes.error ?? sRes.error)!.message)
  const sessions = (sRes.data ?? []) as SessionRow[]
  const base = { date, machines: (mRes.data ?? []) as SaMachine[], sessions }
  if (!sessions.length) return { ...base, entries: [], stops: [], failures: [], quality: [], handovers: [] }

  const ids = sessions.map(s => s.id)
  const [pe, dt, ch, fr, qi, ho] = await Promise.all([
    supabase.from('sa_production_entries').select('id, session_id, recorded_at, good_qty, reject_qty, notes, assortment:sa_assortments(name)')
      .in('session_id', ids).eq('is_cancelled', false).order('recorded_at'),
    supabase.from('sa_downtime_events').select('id, session_id, started_at, ended_at, description, actions_taken, category:sa_downtime_categories(name, code)').in('session_id', ids),
    supabase.from('sa_changeovers').select('id, session_id, started_at, ended_at, reason, from_assortment:sa_assortments!sa_changeovers_from_assortment_id_fkey(name), to_assortment:sa_assortments!sa_changeovers_to_assortment_id_fkey(name)').in('session_id', ids),
    supabase.from('sa_failure_reports').select('session_id, reported_at, component_name, symptoms, priority').in('session_id', ids),
    supabase.from('sa_quality_issues').select('session_id, detected_at, description, affected_qty').in('session_id', ids),
    supabase.from('sa_handovers').select('session_id, created_at, active_issues, adjustments_made, unresolved_failures, quality_info, component_status, recommendations, comment').in('session_id', ids)
  ])
  const failed = pe.error || dt.error || ch.error || fr.error || qi.error || ho.error
  if (failed) throw new Error(`Nie udało się odczytać pełnego przebiegu zmian: ${failed.message}`)

  const downtimes = ((dt.data ?? []) as any[]).map((e): StopRow => {
    const label = e.category?.name ?? 'Przestój'
    return {
      id: e.id, session_id: e.session_id, started_at: e.started_at, ended_at: e.ended_at, label,
      kind: e.category?.code === 'CHANGEOVER' ? 'changeover' : 'stop',
      text: [`${label}${e.description ? `: ${e.description}` : ''}`, e.actions_taken ? `Działania: ${e.actions_taken}` : ''].filter(Boolean).join('. ')
    }
  })
  const changeovers = ((ch.data ?? []) as any[]).map((e): StopRow => ({
    id: e.id, session_id: e.session_id, started_at: e.started_at, ended_at: e.ended_at, label: 'Przezbrojenie', kind: 'changeover',
    text: `Przezbrojenie: ${e.from_assortment?.name ?? '—'} → ${e.to_assortment?.name ?? '—'}${e.reason ? `. Powód: ${e.reason}` : ''}`
  }))
  return {
    ...base,
    entries: (pe.data ?? []) as unknown as EntryRow[],
    stops: [...downtimes, ...changeovers],
    failures: (fr.data ?? []) as FailureRow[],
    quality: (qi.data ?? []) as QualityRow[],
    handovers: (ho.data ?? []) as HandoverRow[]
  }
}

function buildRows(data: DayData, now: number): MachineRow[] {
  const rows = new Map<string, MachineRow>()
  const addRow = (id: string, machine: { name: string; volume_ml?: number | null }) => {
    const row: MachineRow = { machineId: id, ...syringeReportLine(machine), views: [], shifts: byShift(emptyDaySummary), total: emptyDaySummary() }
    rows.set(id, row)
    return row
  }
  data.machines.forEach(m => addRow(m.id, m))
  data.sessions.forEach(session => {
    if (!ALL_SHIFTS.includes(session.shift_type)) return
    // Automat wyłączony później z użycia nadal ma swoją produkcję w tym dniu.
    const row = rows.get(session.machine_id) ?? addRow(session.machine_id, session.machine ?? { name: 'Nieznany automat' })
    const entries = data.entries.filter(e => e.session_id === session.id)
    const lastEntry = entries.length ? new Date(entries[entries.length - 1].recorded_at).getTime() : 0
    const shiftEnd = getShiftEndAt(session.session_date, session.shift_type).getTime()
    const end = sessionEnd(session, now, shiftEnd, lastEntry)
    const stops = data.stops.filter(s => s.session_id === session.id)
    const segments = sessionSegments(session.started_at, end, stops)
    // System zamyka zapomnianą zmianę godzinę po jej końcu — tej godziny nie rysujemy jako pracy.
    const drawn = session.auto_closed_at ? sessionSegments(session.started_at, Math.min(end, Math.max(shiftEnd, lastEntry)), stops) : segments
    const summary = summarizeSession(session, segments, entries.length)
    row.views.push({ session, segments, drawn, summary })
    addDaySummary(row.shifts[session.shift_type], summary)
    addDaySummary(row.total, summary)
  })
  return [...rows.values()].sort(compareSyringeReportLines)
}

function buildEvents(data: DayData): Record<ShiftType, DayEvent[]> {
  const result = byShift<DayEvent[]>(() => [])
  const meta = new Map(data.sessions.map(s => [s.id, s]))
  const push = (sessionId: string, at: string, text: string, hour?: string) => {
    const session = meta.get(sessionId)
    if (!session || !text.trim() || !result[session.shift_type]) return
    result[session.shift_type].push({
      at: new Date(at).getTime(), hour: hour ?? clock(at), text: text.trim(),
      machine: session.machine?.name ?? '-', operator: session.operator?.full_name ?? '-'
    })
  }
  data.entries.forEach(e => { if (e.notes?.trim()) push(e.session_id, e.recorded_at, `${e.notes.trim()}${e.reject_qty > 0 ? ` (braki: ${pieces(e.reject_qty)} szt.)` : ''}`) })
  data.stops.forEach(s => {
    const range = s.ended_at ? `${clock(s.started_at)}–${clock(s.ended_at)} · ${mins((new Date(s.ended_at).getTime() - new Date(s.started_at).getTime()) / 60000)}` : `${clock(s.started_at)} · nadal trwa`
    push(s.session_id, s.started_at, s.text, range)
  })
  data.failures.forEach(f => {
    // Awaria zatrzymująca produkcję sama zakłada przestój z tym samym opisem — nie pokazujemy jej dwa razy.
    const duplicated = data.stops.some(s => s.session_id === f.session_id && s.text.includes(f.symptoms) &&
      Math.abs(new Date(s.started_at).getTime() - new Date(f.reported_at).getTime()) < 60000)
    const high = f.priority === 'critical' || f.priority === 'high' ? ' [priorytet wysoki]' : ''
    if (duplicated && !f.component_name && !high) return
    push(f.session_id, f.reported_at, duplicated ? `Awaria — element: ${f.component_name ?? 'nie podano'}${high}` : `Awaria${f.component_name ? ` (${f.component_name})` : ''}: ${f.symptoms}${high}`)
  })
  data.quality.forEach(q => push(q.session_id, q.detected_at, `Problem jakości: ${q.description}${q.affected_qty ? ` (dot. ${pieces(q.affected_qty)} szt.)` : ''}`))
  data.handovers.forEach(h => push(h.session_id, h.created_at, [
    h.active_issues && `Aktywne problemy: ${h.active_issues}`,
    h.adjustments_made && `Regulacje: ${h.adjustments_made}`,
    h.unresolved_failures && `Nierozwiązane awarie: ${h.unresolved_failures}`,
    h.quality_info && `Jakość: ${h.quality_info}`,
    h.component_status && `Komponenty: ${h.component_status}`,
    h.recommendations && `Zalecenia: ${h.recommendations}`,
    h.comment && `Komentarz: ${h.comment}`
  ].filter(Boolean).join('\n'), 'koniec zmiany'))
  data.sessions.forEach(s => {
    // Notatka z zamknięcia jest zwykle kopią komentarza z przekazania.
    const note = s.summary_notes?.trim() || s.early_end_reason?.trim()
    if (!note || data.handovers.some(h => h.session_id === s.id && h.comment?.trim() === note)) return
    push(s.id, s.ended_at ?? s.started_at, note, 'koniec zmiany')
  })
  ALL_SHIFTS.forEach(s => result[s].sort((a, b) => a.at - b.at))
  return result
}

function timeLine(s: DaySummary) {
  return s.sessions ? `praca ${mins(s.runtime)} | przezbr. ${mins(s.changeover)} | postój ${mins(s.stop)}` : 'brak sesji'
}

/** Stan automatu na zmianie albo w całym dniu: kolor i tekst, żeby nie polegać na samym kolorze. */
function StateBadge({ summary, segments = [] }: { summary: DaySummary; segments?: Segment[] }) {
  const state = machineState(summary)
  if (summary.open) {
    const current = segments[segments.length - 1]
    return current && current.kind !== 'work'
      ? <span className="status-warn">Zmiana otwarta · {current.label}</span>
      : <span className="status-info">Zmiana otwarta</span>
  }
  if (state === 'worked') return <span className="status-ok">Pracował</span>
  if (state === 'no_output') return <span className="status-warn">Bez produkcji</span>
  return <span className="inline-flex rounded-full border border-navy-600 bg-navy-900 px-2.5 py-1 text-xs font-bold text-navy-400">Nie pracował</span>
}

function Timeline({ rows, date, shifts, now }: { rows: MachineRow[]; date: string; shifts: ShiftType[]; now: number }) {
  const from = getShiftStartAt(date, 'I').getTime()
  const to = getShiftEndAt(date, shifts[shifts.length - 1]).getTime()
  const span = to - from
  const left = (value: number) => Math.min(100, Math.max(0, (value - from) / span * 100))
  const ticks: number[] = []
  for (let t = from; t <= to; t += 2 * 3600000) ticks.push(t)
  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title">Co pracowało, a co stało</div>
          <div className="card-sub">Przebieg dnia każdego automatu. Puste pole oznacza, że nikt nie prowadził tam zmiany.</div>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-navy-300">
          {(Object.keys(KIND) as SegmentKind[]).map(kind => (
            <span key={kind} className="inline-flex items-center gap-1.5"><span className={cn('h-2.5 w-2.5 rounded-sm', KIND[kind].bar)} />{KIND[kind].label}</span>
          ))}
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border border-navy-600 bg-navy-900" />Brak zmiany</span>
        </div>
      </div>
      <div>
        <div className="space-y-3 md:space-y-2">
          <div className="grid grid-cols-1 gap-3 text-xs text-navy-400 md:grid-cols-[170px_1fr_90px] lg:grid-cols-[210px_1fr_90px]">
            <span className="hidden md:block" />
            <div className="relative h-4 font-mono">
              {ticks.map((t, i) => (
                <span key={t} className={cn('absolute', i % 2 === 1 && 'hidden sm:inline', i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2')} style={{ left: `${left(t)}%` }}>{clock(t)}</span>
              ))}
            </div>
            <span className="hidden text-right md:block">Praca</span>
          </div>
          {rows.map(row => {
            const segments = row.views.flatMap(v => v.drawn).filter(s => s.to > from && s.from < to)
            return (
              <div key={row.machineId} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 md:grid-cols-[170px_1fr_90px] lg:grid-cols-[210px_1fr_90px]">
                <div className="min-w-0">
                  <div className={cn('truncate text-sm font-bold', row.total.sessions ? 'text-white' : 'text-navy-400')} title={row.machineName}>{row.machineName}</div>
                  <div className="truncate text-xs text-navy-400">{row.productLabel !== row.machineName ? row.productLabel : ''}</div>
                </div>
                <div role="img" className="relative order-last col-span-2 h-7 overflow-hidden md:order-none md:col-span-1 rounded-lg border border-navy-700 bg-navy-900"
                  aria-label={`${row.machineName}: ${row.total.sessions ? timeLine(row.total) : 'nie pracował'}`}>
                  {segments.map((s, i) => (
                    <span key={i} className={cn('absolute inset-y-0', KIND[s.kind].bar)} title={`${clock(s.from)}–${clock(s.to)} · ${s.label} · ${mins((s.to - s.from) / 60000)}`}
                      style={{ left: `${left(s.from)}%`, width: `${Math.max(0.2, left(s.to) - left(s.from))}%` }} />
                  ))}
                  {shifts.slice(1).map(s => <span key={s} className="absolute inset-y-0 w-0.5 bg-navy-800" style={{ left: `${left(getShiftStartAt(date, s).getTime())}%` }} />)}
                  {now > from && now < to && <span className="absolute inset-y-0 w-0.5 bg-white" title="Teraz" style={{ left: `${left(now)}%` }} />}
                </div>
                <div className={cn('text-right font-mono text-sm font-bold', row.total.sessions ? 'text-green-400' : 'text-navy-500')}>{mins(row.total.runtime)}</div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export default function SyringeDayReport({ date, onDateChange, lineSwitch, onEmail, onExport }: {
  date: string
  onDateChange: (date: string) => void
  lineSwitch?: ReactNode
  onEmail: () => void
  onExport: () => void
}) {
  const [loaded, setData] = useState<DayData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const loadSeq = useRef(0)
  // Po zmianie daty nie pokazujemy liczb z poprzedniego dnia.
  const data = loaded?.date === date ? loaded : null

  const load = useCallback(async () => {
    const requestId = ++loadSeq.current
    setLoading(true)
    try {
      const next = await fetchDay(date)
      if (requestId !== loadSeq.current) return
      setData(next); setNow(Date.now()); setError('')
    } catch (e) {
      if (requestId === loadSeq.current) setError(e instanceof Error ? e.message : 'Błąd ładowania')
    }
    if (requestId === loadSeq.current) setLoading(false)
  }, [date])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    let channel = supabase.channel(`sa-day-report-${date}`)
    // Przezbrojenia i przekazania nie są w publikacji realtime, ale ich zapis zawsze zmienia sa_sessions.
    for (const table of ['sa_sessions', 'sa_production_entries', 'sa_downtime_events', 'sa_failure_reports', 'sa_quality_issues'])
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => void load())
    channel.subscribe()
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      supabase.removeChannel(channel)
    }
  }, [date, load])

  const hasOpen = !!data?.sessions.some(s => !s.ended_at)
  useEffect(() => {
    if (!hasOpen) return
    const timer = window.setInterval(() => void load(), 60000)
    return () => window.clearInterval(timer)
  }, [hasOpen, load])

  const rows = useMemo(() => data ? buildRows(data, now) : [], [data, now])
  const events = useMemo(() => data ? buildEvents(data) : byShift<DayEvent[]>(() => []), [data])
  // Linie pracują na I i II; zmianę III pokazujemy tylko, gdy ktoś ją zapisał — żeby nie zgubić produkcji.
  const shifts = useMemo<ShiftType[]>(() => data?.sessions.some(s => s.shift_type === 'III') ? ALL_SHIFTS : ['I', 'II'], [data])
  const totals = useMemo(() => rows.reduce((acc, row) => addDaySummary(acc, row.total), emptyDaySummary()), [rows])
  const shiftTotals = useMemo(() => {
    const result = byShift(emptyDaySummary)
    rows.forEach(row => ALL_SHIFTS.forEach(s => addDaySummary(result[s], row.shifts[s])))
    return result
  }, [rows])
  const reasons = useMemo(() => stopReasons(rows.flatMap(row => row.views.map(v => ({ machine: row.machineName, segments: v.segments })))), [rows])
  const products = useMemo(() => {
    const map = new Map<string, { good: number; reject: number }>()
    data?.entries.forEach(e => {
      const name = e.assortment?.name ?? data.sessions.find(s => s.id === e.session_id)?.assortment?.name ?? 'Nieznany asortyment'
      const item = map.get(name) ?? { good: 0, reject: 0 }
      item.good += e.good_qty; item.reject += e.reject_qty
      map.set(name, item)
    })
    return [...map.entries()].sort((a, b) => b[1].good - a[1].good)
  }, [data])

  const sessionById = useMemo(() => new Map(data?.sessions.map(s => [s.id, s])), [data])
  const working = rows.filter(r => machineState(r.total) === 'worked').length
  const notWorking = rows.filter(r => machineState(r.total) === 'idle')
  const noOutput = rows.filter(r => machineState(r.total) === 'no_output')
  const plan = planPercent(totals)
  const wait = !data && loading
  const maxReason = reasons[0]?.minutes || 1
  const segmentsOf = (row: MachineRow, shift?: ShiftType) => row.views.filter(v => v.session.ended_at === null && (!shift || v.session.shift_type === shift)).flatMap(v => v.segments)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Raport dnia · Linie strzykawkowe</h1>
          <p className="text-navy-400 mt-1">Produkcja, odrzut i przebieg zmian w jednym widoku</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {lineSwitch}
          <button className="btn-secondary text-xs py-2 px-3" onClick={() => onDateChange(addDays(date, -1))}>← Poprzedni</button>
          <input className="input w-[170px]" type="date" aria-label="Dzień raportu" value={date} onChange={e => { if (e.target.value) onDateChange(e.target.value) }} />
          <button className="btn-secondary text-xs py-2 px-3" onClick={() => onDateChange(addDays(date, 1))}>Następny →</button>
          <button className="btn-secondary text-xs py-2 px-3" onClick={() => void load()}>{loading ? '...' : 'Odśwież'}</button>
          <button className="btn-secondary text-xs py-2 px-3" onClick={onExport}>Eksport danych</button>
          <button className="btn-primary text-xs py-2 px-4" onClick={onEmail}>Generuj email</button>
        </div>
      </div>

      {error && <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}{data ? ' Poniżej ostatnio odczytane dane.' : ''}</div>}

      {(data || loading) && <>
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {[
            { label: 'Produkcja łącznie', value: `${pieces(totals.good)} szt`, color: 'text-brand', sub: plan != null ? `${plan}% planu` : 'brak planu' },
            { label: 'Odrzut łącznie', value: `${pieces(totals.reject)} szt`, color: totals.reject ? 'text-red-400' : 'text-green-400', sub: `${pct(totals.good, totals.reject)} produkcji` },
            { label: 'Automaty', value: `${working} z ${rows.length}`, color: working === rows.length ? 'text-green-400' : 'text-amber-400', sub: 'z produkcją w tym dniu' },
            { label: 'Rozliczone zmiany', value: `${totals.sessions - totals.open} z ${totals.sessions}`, color: totals.open ? 'text-amber-400' : 'text-green-400', sub: `${totals.entries} wpisów` },
            { label: 'Czas pracy', value: mins(totals.runtime), color: 'text-green-400', sub: 'suma automatów' },
            { label: 'Przezbr. + postój', value: mins(totals.changeover + totals.stop), color: totals.changeover + totals.stop ? 'text-amber-400' : 'text-green-400', sub: 'suma automatów' }
          ].map(item => (
            <div key={item.label} className="kpi-card">
              <div className="kpi-label">{item.label}</div>
              <div className={cn('kpi-value text-xl', item.color)}>{wait ? '...' : item.value}</div>
              <div className="kpi-sub">{wait ? date : item.sub}</div>
            </div>
          ))}
        </div>
      </>}

      {data && <>
        {totals.autoClosed > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            Zmiany zamknięte automatycznie przez system: {totals.autoClosed}. Operator ich nie rozliczył, więc czas pracy może być zawyżony.
          </div>
        )}

        <Timeline rows={rows} date={date} shifts={shifts} now={now} />

        {(notWorking.length > 0 || noOutput.length > 0) && (
          <div className="card space-y-2 text-sm">
            {notWorking.length > 0 && <p className="text-navy-200"><span className="font-bold text-white">Nie pracowały ({notWorking.length}):</span> {notWorking.map(r => r.machineName).join(', ')}</p>}
            {noOutput.length > 0 && <p className="text-navy-200"><span className="font-bold text-amber-300">Zmiana zapisana, ale bez produkcji ({noOutput.length}):</span> {noOutput.map(r => r.machineName).join(', ')}</p>}
          </div>
        )}

        <div className={cn('grid grid-cols-1 gap-3', shifts.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2')}>
          {shifts.map(shift => {
            const s = shiftTotals[shift]
            return (
              <div key={shift} className="kpi-card">
                <div className="kpi-label">Czasy — zmiana {shift}</div>
                <div className="grid grid-cols-3 gap-2">
                  {([['work', s.runtime], ['changeover', s.changeover], ['stop', s.stop]] as [SegmentKind, number][]).map(([kind, value]) => (
                    <div key={kind}>
                      <div className="text-xs text-navy-400">{KIND[kind].label}</div>
                      <div className={cn('font-mono text-lg font-bold', KIND[kind].text)}>{mins(value)}</div>
                    </div>
                  ))}
                </div>
                <div className="kpi-sub mt-2">
                  {pieces(s.good)} szt | {s.entries} wpisów | {!s.sessions ? 'brak sesji' : s.open ? `otwarte zmiany: ${s.open}` : 'rozliczone'}
                </div>
              </div>
            )
          })}
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Produkcja według zmian</div>
              <div className="card-sub">Każdy automat osobno, zmiany i suma dnia</div>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-navy-700 text-xs font-bold uppercase tracking-wider text-navy-400">
                  <th className="py-2 px-3 text-left">Automat</th>
                  {shifts.map(s => <th key={s} className="py-2 px-3 text-center">Zmiana {s}</th>)}
                  <th className="py-2 px-3 text-center">Łącznie</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={shifts.length + 2} className="py-8 text-center text-navy-500">Brak aktywnych automatów</td></tr>}
                {rows.map((row, index) => (
                  <Fragment key={row.machineId}>
                    {(index === 0 || rows[index - 1].category !== row.category) && (
                      <tr><td colSpan={shifts.length + 2} className="bg-navy-900 px-3 py-2 text-xs font-bold text-brand">{row.category}</td></tr>
                    )}
                    <tr className="border-b border-navy-800">
                      <td className="py-3 px-3 align-top">
                        <div className="font-bold text-white">{row.machineName}</div>
                        {row.productLabel !== row.machineName && <div className="mb-2 text-xs text-navy-400">{row.productLabel}</div>}
                        <StateBadge summary={row.total} segments={segmentsOf(row)} />
                      </td>
                      {shifts.map(shift => {
                        const s = row.shifts[shift]
                        const views = row.views.filter(v => v.session.shift_type === shift)
                        if (!s.sessions) return (
                          <td key={shift} className="py-3 px-3 text-center">
                            <div className="text-xs italic text-navy-400">Nie pracował</div>
                            <div className="mt-0.5 text-xs text-navy-500">brak sesji</div>
                          </td>
                        )
                        const shiftPlan = planPercent(s)
                        return (
                          <td key={shift} className="py-3 px-3 text-center align-top">
                            <div className="font-mono text-lg font-bold text-white">{pieces(s.good)} szt</div>
                            {s.runtime > 0 && <div className="mt-1 text-xs text-cyan-300">{pieces(correctedHourlyRate(s.good, s.runtime) ?? 0)} szt./h</div>}
                            {shiftPlan != null && <div className={cn('mt-1 text-xs font-bold', shiftPlan >= 100 ? 'text-green-400' : shiftPlan >= 80 ? 'text-amber-400' : 'text-red-400')}>{shiftPlan}% planu ({pieces(s.plan)})</div>}
                            <div className="mt-1 text-xs text-navy-400">
                              odrzut <span className="font-mono text-red-300">{pieces(s.reject)}</span> ({pct(s.good, s.reject)}) | wpisy {s.entries}
                            </div>
                            <div className="mt-2 rounded-lg bg-navy-900 px-2 py-1.5 text-xs leading-relaxed text-navy-300">
                              <span className="font-mono text-green-300">praca {mins(s.runtime)}</span><br />
                              przezbr. {mins(s.changeover)} | postój {mins(s.stop)}
                            </div>
                            {(s.open > 0 || machineState(s) === 'no_output') && <div className="mt-2"><StateBadge summary={s} segments={segmentsOf(row, shift)} /></div>}
                            {s.autoClosed > 0 && <div className="mt-2 text-xs text-amber-300">zamknięta automatycznie</div>}
                            <div className="mt-2 text-xs text-navy-400">{[...new Set(views.map(v => v.session.operator?.full_name).filter(Boolean))].join(', ')}</div>
                          </td>
                        )
                      })}
                      <td className="bg-brand/10 py-3 px-3 text-center align-top">
                        <div className="font-mono text-xl font-bold text-brand">{pieces(row.total.good)} szt</div>
                        <div className="mt-1 text-xs text-navy-300">odrzut {pieces(row.total.reject)} | wpisy {row.total.entries}</div>
                        <div className="mt-2 rounded-lg bg-navy-900/70 px-2 py-1.5 text-xs leading-relaxed text-navy-200">{timeLine(row.total)}</div>
                      </td>
                    </tr>
                  </Fragment>
                ))}
                {rows.length > 0 && (
                  <tr className="bg-navy-800/70">
                    <td className="py-3 px-3 font-bold text-white">Łącznie</td>
                    {shifts.map(s => (
                      <td key={s} className="py-3 px-3 text-center">
                        <div className="font-mono text-lg font-bold text-white">{pieces(shiftTotals[s].good)} szt</div>
                        <div className="mt-1 text-xs text-navy-400">odrzut {pieces(shiftTotals[s].reject)}</div>
                        <div className="mt-2 text-xs text-navy-300">{timeLine(shiftTotals[s])}</div>
                      </td>
                    ))}
                    <td className="bg-brand/20 py-3 px-3 text-center">
                      <div className="font-mono text-xl font-bold text-brand">{pieces(totals.good)} szt</div>
                      <div className="mt-1 text-xs text-navy-300">odrzut {pieces(totals.reject)}</div>
                      <div className="mt-2 text-xs text-navy-200">{timeLine(totals)}</div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <div className="card">
            <div className="card-header"><div>
              <div className="card-title">Dlaczego stały</div>
              <div className="card-sub">Powody postojów i przezbrojeń, od najdłuższego</div>
            </div></div>
            <div className="space-y-3">
              {reasons.length === 0 && <div className="text-sm italic text-navy-400">Brak zapisanych postojów.</div>}
              {reasons.map(r => (
                <div key={r.kind + r.label}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="font-bold text-white">{r.label}</span>
                    <span className={cn('whitespace-nowrap font-mono font-bold', KIND[r.kind].text)}>{r.minutes < 1 ? '<1min' : mins(r.minutes)}</span>
                  </div>
                  <div className="my-1 h-1.5 rounded-full bg-navy-900"><div className={cn('h-full rounded-full', KIND[r.kind].bar)} style={{ width: `${Math.max(1, r.minutes / maxReason * 100)}%` }} /></div>
                  <div className="text-xs text-navy-400">{r.count}× · {r.machines.join(', ')}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="card">
            <div className="card-header"><div>
              <div className="card-title">Asortymenty</div>
              <div className="card-sub">Produkcja dobra i odrzut według wyrobu</div>
            </div></div>
            {products.length === 0 && <div className="text-sm italic text-navy-400">Brak produkcji.</div>}
            {products.map(([name, p]) => (
              <div key={name} className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-navy-700 py-2 text-sm last:border-0">
                <span className="text-navy-200">{name}</span>
                <span><span className="font-mono font-bold text-green-300">{pieces(p.good)} szt</span> <span className="ml-2 font-mono text-xs text-red-300">odrz. {pieces(p.reject)} ({pct(p.good, p.reject)})</span></span>
              </div>
            ))}
          </div>
        </div>

        <div className={cn('grid grid-cols-1 gap-4', shifts.length === 3 ? 'xl:grid-cols-3' : 'xl:grid-cols-2')}>
          {shifts.map(shift => (
            <div key={shift} className="card">
              <div className="card-header"><div>
                <div className="card-title">Zmiana {shift}</div>
                <div className="card-sub">{pieces(shiftTotals[shift].good)} szt | odrzut {pieces(shiftTotals[shift].reject)} | {shiftTotals[shift].sessions ? `praca ${mins(shiftTotals[shift].runtime)}` : 'brak sesji'}</div>
              </div></div>
              <div className="space-y-3">
                {events[shift].length === 0 && <div className="rounded-xl border border-navy-700 bg-navy-900 p-4 text-sm italic text-navy-400">Brak zdarzeń do odnotowania.</div>}
                {events[shift].map((event, index) => (
                  <div key={`${event.at}-${index}`} className="rounded-xl border border-navy-700 bg-navy-900 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold text-white">{event.machine}</div>
                      <div className="font-mono text-xs text-navy-400">{event.hour}</div>
                    </div>
                    <div className="mt-1 text-xs text-navy-400">{event.operator}</div>
                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-navy-200">{event.text}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="card">
          <div className="card-header"><div>
            <div className="card-title">Pełny przebieg dnia</div>
            <div className="card-sub">Wszystkie wpisy produkcji w kolejności zapisu</div>
          </div></div>
          <div className="space-y-2">
            {data.entries.length === 0 && <div className="py-8 text-center text-navy-400">Brak wpisów w wybranym dniu</div>}
            {data.entries.map(entry => {
              const session = sessionById.get(entry.session_id)
              return (
                <div key={entry.id} className="rounded-xl border border-navy-700 bg-navy-900 p-3">
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-[80px_1fr_130px_120px] md:items-center">
                    <div className="font-mono text-sm font-bold text-white">{clock(entry.recorded_at)}</div>
                    <div>
                      <div className="font-bold text-white">{session?.machine?.name ?? '-'}</div>
                      <div className="text-xs text-navy-400">Zmiana {session?.shift_type ?? '-'} | {session?.operator?.full_name ?? '-'} | {entry.assortment?.name ?? session?.assortment?.name ?? '-'}</div>
                    </div>
                    <div className="font-mono font-bold text-green-300">{pieces(entry.good_qty)} szt</div>
                    <div className="font-mono text-red-300">odrz. {pieces(entry.reject_qty)}</div>
                  </div>
                  {entry.notes?.trim() && <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-navy-800 px-3 py-2 text-sm leading-relaxed text-navy-200">{entry.notes.trim()}</p>}
                </div>
              )
            })}
          </div>
        </div>
      </>}
    </div>
  )
}
