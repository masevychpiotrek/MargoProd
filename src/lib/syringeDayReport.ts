// Obliczenia „Raportu dnia” linii strzykawkowych. Bez importów wartości — testowane w node.
import type { ShiftType } from '@/types/database'

export type SegmentKind = 'work' | 'changeover' | 'stop'
export type Segment = { kind: SegmentKind; from: number; to: number; label: string }

export type DaySession = {
  id: string; machine_id: string; shift_type: ShiftType
  started_at: string; ended_at: string | null; auto_closed_at?: string | null
  total_good: number | null; total_reject: number | null
  total_runtime_min: number | null; total_downtime_min: number | null
  plan_qty: number | null
}

/** Przestój albo przezbrojenie; label = powód pokazywany kierownikowi. */
export type DayStop = { session_id: string; kind: 'changeover' | 'stop'; started_at: string; ended_at: string | null; label: string }

export type DaySummary = {
  sessions: number; open: number; autoClosed: number
  good: number; reject: number; entries: number
  plan: number; goodWithPlan: number
  runtime: number; changeover: number; stop: number
}

export type MachineState = 'worked' | 'no_output' | 'idle'

export const emptyDaySummary = (): DaySummary => ({
  sessions: 0, open: 0, autoClosed: 0, good: 0, reject: 0, entries: 0,
  plan: 0, goodWithPlan: 0, runtime: 0, changeover: 0, stop: 0
})

export function addDaySummary(target: DaySummary, source: DaySummary) {
  for (const key of Object.keys(target) as (keyof DaySummary)[]) target[key] += source[key]
  return target
}

/**
 * Koniec liczenia czasu sesji. Otwarta sesja liczy się do teraz, ale nie dłużej niż do końca zmiany
 * (albo do ostatniego wpisu, jeśli był później) — zapomniana zmiana nie „pracuje” całą noc.
 */
export function sessionEnd(session: Pick<DaySession, 'started_at' | 'ended_at'>, now: number, shiftEnd: number, lastEntry = 0) {
  if (session.ended_at) return new Date(session.ended_at).getTime()
  return Math.max(new Date(session.started_at).getTime(), Math.min(now, Math.max(shiftEnd, lastEntry)))
}

/** Dzieli sesję na kolejne odcinki. Nakładające się zdarzenia liczą się raz; przezbrojenie ma pierwszeństwo. */
export function sessionSegments(startedAt: string, end: number, stops: DayStop[]): Segment[] {
  const start = new Date(startedAt).getTime()
  if (end <= start) return []
  const ranges = stops.map(s => ({
    kind: s.kind, label: s.label,
    from: Math.max(start, new Date(s.started_at).getTime()),
    to: Math.min(end, s.ended_at ? new Date(s.ended_at).getTime() : end)
  })).filter(r => r.to > r.from)
  const points = [...new Set([start, end, ...ranges.flatMap(r => [r.from, r.to])])].sort((a, b) => a - b)
  const result: Segment[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const [from, to] = [points[i], points[i + 1]]
    const active = ranges.filter(r => r.from <= from && r.to >= to)
    const hit = active.find(r => r.kind === 'changeover') ?? active[0]
    const kind: SegmentKind = hit?.kind ?? 'work'
    const label = hit?.label ?? 'Praca'
    const last = result[result.length - 1]
    if (last && last.kind === kind && last.label === label) last.to = to
    else result.push({ kind, from, to, label })
  }
  return result
}

const minutes = (segments: Segment[], kind: SegmentKind) =>
  segments.filter(s => s.kind === kind).reduce((sum, s) => sum + s.to - s.from, 0) / 60000

/**
 * Wynik jednej sesji. Zamknięta sesja używa czasów zapisanych w bazie (te same liczby co eksport i email),
 * otwarta — czasu liczonego na bieżąco.
 */
export function summarizeSession(session: DaySession, segments: Segment[], entries: number): DaySummary {
  const changeoverLive = Math.round(minutes(segments, 'changeover'))
  const stoppedLive = Math.round(minutes(segments, 'changeover') + minutes(segments, 'stop'))
  const stored = !!session.ended_at && session.total_runtime_min != null && session.total_downtime_min != null
  const stopped = stored ? session.total_downtime_min! : stoppedLive
  const changeover = Math.min(changeoverLive, stopped)
  const good = session.total_good ?? 0
  const plan = session.plan_qty ?? 0
  return {
    sessions: 1, open: session.ended_at ? 0 : 1, autoClosed: session.auto_closed_at ? 1 : 0,
    good, reject: session.total_reject ?? 0, entries,
    plan, goodWithPlan: plan > 0 ? good : 0,
    runtime: stored ? session.total_runtime_min! : Math.round(minutes(segments, 'work')),
    changeover, stop: stopped - changeover
  }
}

export function machineState(summary: DaySummary): MachineState {
  if (!summary.sessions) return 'idle'
  return summary.good + summary.reject > 0 ? 'worked' : 'no_output'
}

/** Realizacja planu — tylko sesje z planem, żeby produkcja bez planu nie zawyżała wyniku. */
export function planPercent(summary: DaySummary) {
  return summary.plan > 0 ? Math.round(summary.goodWithPlan / summary.plan * 100) : null
}

export type StopReason = { label: string; kind: 'changeover' | 'stop'; minutes: number; count: number; machines: string[] }

export function stopReasons(items: { machine: string; segments: Segment[] }[]): StopReason[] {
  const map = new Map<string, StopReason>()
  for (const { machine, segments } of items) for (const s of segments) {
    if (s.kind === 'work') continue
    const key = `${s.kind}/${s.label}`
    const row = map.get(key) ?? { label: s.label, kind: s.kind, minutes: 0, count: 0, machines: [] }
    row.minutes += (s.to - s.from) / 60000
    row.count += 1
    if (!row.machines.includes(machine)) row.machines.push(machine)
    map.set(key, row)
  }
  return [...map.values()].sort((a, b) => b.minutes - a.minutes)
}
