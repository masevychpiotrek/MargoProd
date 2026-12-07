// Wskaźniki raportu dnia liczone z uporządkowanych wpisów godzinowych
// (obszar / objaw / stacja / minuty / co zrobiono / status – lista z 093_issue_presets).
// Moduł bez importów wartości, żeby testy node mogły go załadować bezpośrednio.

export type DayShift = 'I' | 'II' | 'III'
export type IssueKind = 'downtime' | 'reject'

export interface StatReport {
  machine_id: string
  shift_type: DayShift | null
  hour_block: string
  hour_start: number
  good_count: number
  reject_count: number
  target?: number | null
  downtime_min?: number | null
  segment_id?: string | null
  downtime_reason?: string | null
  downtime_category?: string | null
  downtime_problem_name?: string | null
  downtime_station?: string | null
  downtime_action_taken?: string | null
  downtime_status?: string | null
  downtime_validated_by?: string | null
  reject_reason?: string | null
  reject_category?: string | null
  reject_problem_name?: string | null
  reject_station?: string | null
  reject_action_taken?: string | null
  reject_status?: string | null
  reject_validated_by?: string | null
}

export interface IssueLabels {
  category: Record<string, string>
  station: Record<number, string>
}

export interface IssueEntry {
  kind: IssueKind
  machineId: string
  shift: DayShift | null
  hour: string
  hourStart: number
  structured: boolean
  code: string | null
  area: string
  symptom: string | null
  station: number | null
  minutes: number
  pieces: number
  action: string | null
  status: string | null
  resolved: boolean | null
  text: string
  note: string | null
}

const OTHER_AREA = 'Inne / opis operatora'

export function stationNumber(value: string | null | undefined): number | null {
  const m = value?.match(/^st_(\d+)$/)
  return m ? parseInt(m[1], 10) : null
}

export function resolvedFromStatus(status: string | null | undefined): boolean | null {
  if (!status) return null
  if (status.startsWith('rozwiazane')) return true
  if (status === 'wystepuje_nadal' || status.startsWith('wymaga')) return false
  return null
}

// Jeden wpis godzinowy może mieć przestój i odrzut – każdy to osobne zdarzenie.
export function issueEntries(reports: StatReport[], labels: IssueLabels): IssueEntry[] {
  const out: IssueEntry[] = []
  for (const r of reports) {
    for (const kind of ['downtime', 'reject'] as const) {
      const reason = (kind === 'downtime' ? r.downtime_reason : r.reject_reason)?.trim() ?? ''
      const code = (kind === 'downtime' ? r.downtime_category : r.reject_category) ?? null
      const structured = (kind === 'downtime' ? r.downtime_validated_by : r.reject_validated_by) === 'preset'
      const station = stationNumber(kind === 'downtime' ? r.downtime_station : r.reject_station)
      if (!reason && !(structured && (code || station))) continue
      const known = structured && code && code !== 'inne' ? labels.category[code] : undefined
      const problem = (kind === 'downtime' ? r.downtime_problem_name : r.reject_problem_name) ?? null
      const status = (kind === 'downtime' ? r.downtime_status : r.reject_status) ?? null
      out.push({
        kind, machineId: r.machine_id, shift: r.shift_type, hour: r.hour_block, hourStart: r.hour_start,
        structured, code: structured ? code : null,
        area: known ?? (kind === 'reject' && structured && station && !code ? 'Przyczyna nieustalona' : OTHER_AREA),
        symptom: known && problem && problem !== known ? problem : null,
        station,
        minutes: kind === 'downtime' ? Math.max(0, r.downtime_min ?? 0) : 0,
        pieces: kind === 'reject' ? Math.max(0, r.reject_count) : 0,
        action: (kind === 'downtime' ? r.downtime_action_taken : r.reject_action_taken) ?? null,
        status, resolved: resolvedFromStatus(status),
        text: reason,
        // describeSelection dopisuje notatkę operatora po „. ” (pomijając „st. 9”).
        note: structured ? (reason.match(/(?<!\bst)\.\s+([\s\S]+)$/)?.[1].trim() || null) : null
      })
    }
  }
  return out
}

export interface AreaStat { area: string; minutes: number; count: number; share: number }

// Pareto przestojów: obszary maszyny wg zgłoszonych minut.
export function downtimeByArea(entries: IssueEntry[]): AreaStat[] {
  const map = new Map<string, AreaStat>()
  entries.filter(e => e.kind === 'downtime').forEach(e => {
    const s = map.get(e.area) ?? { area: e.area, minutes: 0, count: 0, share: 0 }
    s.minutes += e.minutes; s.count += 1
    map.set(e.area, s)
  })
  const list = Array.from(map.values())
  const total = list.reduce((n, s) => n + s.minutes, 0)
  list.forEach(s => { s.share = total > 0 ? s.minutes / total : 0 })
  return list.sort((a, b) => b.minutes - a.minutes || b.count - a.count || a.area.localeCompare(b.area, 'pl'))
}

export interface ControlStat { station: number | null; name: string; pieces: number; entries: number; share: number }

// Odrzut wg stacji kontrolnej (z wpisu „Która kontrola odrzuca?”).
// Odrzut bez wskazanej kontroli trafia do osobnej pozycji, żeby suma się zgadzała.
export function rejectByControl(reports: StatReport[], labels: IssueLabels): ControlStat[] {
  const map = new Map<string, ControlStat>()
  reports.forEach(r => {
    if (r.reject_count <= 0) return
    const st = stationNumber(r.reject_station)
    const key = st === null ? '-' : String(st)
    const s = map.get(key) ?? {
      station: st, name: st === null ? 'Bez wskazanej kontroli' : `St. ${st}${labels.station[st] ? ` · ${labels.station[st]}` : ''}`,
      pieces: 0, entries: 0, share: 0
    }
    s.pieces += r.reject_count; s.entries += 1
    map.set(key, s)
  })
  const list = Array.from(map.values())
  const total = list.reduce((n, s) => n + s.pieces, 0)
  list.forEach(s => { s.share = total > 0 ? s.pieces / total : 0 })
  return list.sort((a, b) => (a.station === null ? 1 : 0) - (b.station === null ? 1 : 0) || b.pieces - a.pieces)
}

export interface SymptomStat {
  kind: IssueKind; area: string; symptom: string | null; station: number | null
  count: number; minutes: number; pieces: number; machineIds: string[]; hours: string[]
}

// Powtarzające się problemy: ten sam obszar + objaw + stacja.
export function topSymptoms(entries: IssueEntry[], limit = 6): SymptomStat[] {
  const map = new Map<string, SymptomStat>()
  entries.filter(e => e.structured && e.area !== OTHER_AREA).forEach(e => {
    const key = `${e.kind}|${e.area}|${e.symptom ?? ''}|${e.station ?? ''}`
    const s = map.get(key) ?? { kind: e.kind, area: e.area, symptom: e.symptom, station: e.station, count: 0, minutes: 0, pieces: 0, machineIds: [], hours: [] }
    s.count += 1; s.minutes += e.minutes; s.pieces += e.pieces
    if (!s.machineIds.includes(e.machineId)) s.machineIds.push(e.machineId)
    s.hours.push(e.hour)
    map.set(key, s)
  })
  return Array.from(map.values())
    .sort((a, b) => b.count - a.count || b.minutes - a.minutes || b.pieces - a.pieces)
    .slice(0, limit)
}

// Problemy, których ostatni wpis mówi „nadal występuje” (później nie zgłoszono rozwiązania).
export function openIssues(entries: IssueEntry[]): IssueEntry[] {
  const order = (e: IssueEntry) => `${e.shift === 'I' ? 0 : e.shift === 'II' ? 1 : 2}-${String((e.hourStart + 18) % 24).padStart(2, '0')}`
  const last = new Map<string, IssueEntry>()
  entries.filter(e => e.structured && e.resolved !== null)
    .sort((a, b) => order(a).localeCompare(order(b)))
    .forEach(e => last.set(`${e.machineId}|${e.kind}|${e.code ?? e.area}|${e.station ?? ''}`, e))
  return Array.from(last.values()).filter(e => e.resolved === false)
}

export interface DayKpis {
  good: number; reject: number; rejectPct: number
  target: number; efficiencyPct: number | null
  downtimeMin: number; downtimeEntries: number; rejectEntries: number
  resolved: number; unresolved: number; structuredShare: number | null
  topArea: AreaStat | null; topControl: ControlStat | null
}

export function dayKpis(reports: StatReport[], entries: IssueEntry[], labels: IssueLabels): DayKpis {
  const good = reports.reduce((n, r) => n + r.good_count, 0)
  const reject = reports.reduce((n, r) => n + r.reject_count, 0)
  const withTarget = reports.filter(r => (r.target ?? 0) > 0)
  const target = withTarget.reduce((n, r) => n + (r.target ?? 0), 0)
  const goodOnTarget = withTarget.reduce((n, r) => n + r.good_count, 0)
  const areas = downtimeByArea(entries)
  const controls = rejectByControl(reports, labels).filter(c => c.station !== null)
  return {
    good, reject,
    rejectPct: good + reject > 0 ? reject / (good + reject) * 100 : 0,
    target, efficiencyPct: target > 0 ? goodOnTarget / target * 100 : null,
    downtimeMin: entries.filter(e => e.kind === 'downtime').reduce((n, e) => n + e.minutes, 0),
    downtimeEntries: entries.filter(e => e.kind === 'downtime').length,
    rejectEntries: entries.filter(e => e.kind === 'reject').length,
    resolved: entries.filter(e => e.resolved === true).length,
    unresolved: openIssues(entries).length,
    structuredShare: entries.length ? entries.filter(e => e.structured).length / entries.length : null,
    topArea: areas.find(a => a.minutes > 0) ?? areas[0] ?? null,
    topControl: controls[0] ?? null
  }
}

// ─── Asortymenty (IS PRO) ────────────────────────────────────────────────────

export interface StatSegment {
  id: string; machine_id: string; shift_type: DayShift | null
  assortment: string; started_at: string; ended_at: string | null
  final_good: number | null; final_reject: number | null
}
export interface StatChangeover { machine_id: string; shift_type?: DayShift | null; started_at: string; ended_at: string | null }

export interface AssortmentRun {
  machineId: string; shift: DayShift | null; assortment: string
  start: string; end: string | null; minutes: number | null
  good: number; reject: number; perHour: number | null
}
export interface AssortmentTotal { assortment: string; good: number; reject: number; runs: number; machineIds: string[] }
export interface ChangeoverStat { machineId: string; count: number; minutes: number; running: number }

export function assortmentRuns(segments: StatSegment[], reports: StatReport[]): AssortmentRun[] {
  return segments.map(s => {
    const own = reports.filter(r => r.segment_id === s.id)
    const good = own.length ? own.reduce((n, r) => n + r.good_count, 0) : (s.final_good ?? 0)
    const reject = own.length ? own.reduce((n, r) => n + r.reject_count, 0) : (s.final_reject ?? 0)
    const minutes = s.ended_at ? Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000)) : null
    return {
      machineId: s.machine_id, shift: s.shift_type, assortment: s.assortment,
      start: s.started_at, end: s.ended_at, minutes, good, reject,
      perHour: minutes && minutes >= 30 ? Math.round(good / (minutes / 60)) : null
    }
  }).sort((a, b) => a.machineId.localeCompare(b.machineId) || a.start.localeCompare(b.start))
}

export function assortmentTotals(runs: AssortmentRun[]): AssortmentTotal[] {
  const map = new Map<string, AssortmentTotal>()
  runs.forEach(r => {
    const t = map.get(r.assortment) ?? { assortment: r.assortment, good: 0, reject: 0, runs: 0, machineIds: [] }
    t.good += r.good; t.reject += r.reject; t.runs += 1
    if (!t.machineIds.includes(r.machineId)) t.machineIds.push(r.machineId)
    map.set(r.assortment, t)
  })
  return Array.from(map.values()).sort((a, b) => b.good - a.good)
}

export function changeoverStats(changeovers: StatChangeover[]): ChangeoverStat[] {
  const map = new Map<string, ChangeoverStat>()
  changeovers.forEach(c => {
    const s = map.get(c.machine_id) ?? { machineId: c.machine_id, count: 0, minutes: 0, running: 0 }
    s.count += 1
    if (c.ended_at) s.minutes += Math.max(0, Math.round((Date.parse(c.ended_at) - Date.parse(c.started_at)) / 60000))
    else s.running += 1
    map.set(c.machine_id, s)
  })
  return Array.from(map.values())
}

export function isChristmasSeason(date: string): boolean {
  const [, m, d] = date.split('-').map(Number)
  return (m === 12) || (m === 1 && d <= 6)
}

// Sobota / niedziela: pracuje jedna lub dwie zmiany, brak produkcji nie wymaga wyjaśnienia.
export function isWeekend(date: string): boolean {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay()
  return day === 0 || day === 6
}
