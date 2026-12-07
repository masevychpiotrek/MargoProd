// Podgląd maila „raport dnia” na przykładowych danych, bez logowania.
import { buildDayReportEmail, santaHatDataUrl, type MachineDayRow, type ShiftSummary } from '../src/lib/dayReportEmail'
import { assortmentRuns, changeoverStats, issueEntries, type StatReport } from '../src/lib/dayReportStats'
import { PRESET_CATEGORY_LABELS, STATION_NAMES } from '../src/lib/issuePresets'

const labels = { category: PRESET_CATEGORY_LABELS, station: STATION_NAMES }
const shiftOf = (h: number) => (h >= 6 && h < 14 ? 'I' : h >= 14 && h < 22 ? 'II' : 'III') as 'I' | 'II' | 'III'
const hours = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5]
const block = (h: number) => `${String(h).padStart(2, '0')}:00-${String((h + 1) % 24).padStart(2, '0')}:00`
const dt = (code: string, label: string, opt: string | null, st: number, min: number, action: string, status: string, note = '') => ({
  downtime_validated_by: 'preset', downtime_category: code, downtime_problem_name: opt ?? label, downtime_station: `st_${st}`,
  downtime_min: min, downtime_action_taken: action, downtime_status: status,
  downtime_reason: `${label}${opt ? ` – ${opt}` : ''} · st. ${st} · ${min} min · Zrobiono: ${action}${note ? `. ${note}` : ''}`
})
const rj = (st: number, code: string | null, opt: string | null, n: number) => ({
  reject_validated_by: 'preset', reject_station: `st_${st}`, reject_category: code, reject_problem_name: opt, reject_count: n,
  reject_reason: `Odrzut st. ${st}${code ? ` · ${PRESET_CATEGORY_LABELS[code] ?? code}` : ''}`
})
const extra: Record<string, Record<number, object>> = {
  A3: {
    7: dt('dren', 'Dren', 'Dren się plącze', 3, 15, 'Usunięcie zacięcia', 'rozwiazane_operator'),
    9: { ...dt('dren', 'Dren', 'Dren się plącze', 3, 10, 'Usunięcie zacięcia', 'rozwiazane_operator'), ...rj(6, null, null, 60) },
    15: dt('komora_kroplowa', 'Komora kroplowa', null, 13, 20, 'Czyszczenie', 'rozwiazane_operator', 'Zapchana dysza rozpuszczalnika'),
    22: { ...dt('dren', 'Dren', 'Dren się plącze', 3, 25, 'Wezwany UR / mechanik', 'wystepuje_nadal'), notes: 'Mechanik zaplanował wymianę prowadnicy rano.' },
  },
  A4: {
    6: dt('filtr_plynu', 'Filtr płynu', 'Filtr się zrywa', 30, 15, 'Wymiana materiału', 'wystepuje_nadal'),
    8: { ...dt('filtr_plynu', 'Filtr płynu', 'Filtr się zrywa', 30, 10, 'Regulacja', 'rozwiazane_operator'), ...rj(20, 'tasma', 'Niezgrzana', 120) },
    16: rj(11, null, null, 45),
    18: { ...dt('igla', 'Igła', null, 48, 30, 'Regulacja', 'rozwiazane_ur'), ...rj(20, 'tasma', 'Niezgrzana', 80) },
    2: { downtime_reason: 'stara notatka: automat stał przez brak opakowań', downtime_min: 20 },
  }
}
const saturday = new URLSearchParams(location.search).has('sat')
const reports: StatReport[] = (['A3', 'A4'] as const).flatMap(m => hours.filter(h => !(m === 'A3' && h >= 0 && h < 6) && !(saturday && shiftOf(h) !== 'I') && !(saturday && m === 'A4')).map(h => ({
  machine_id: m, shift_type: shiftOf(h), hour_start: h, hour_block: block(h),
  good_count: 2300 - (h % 5) * 120, reject_count: 12, target: 2400, downtime_min: 0,
  segment_id: m === 'A4' ? (hours.indexOf(h) < 10 ? 'seg1' : 'seg2') : 'seg3',
  ...(extra[m][h] ?? {})
} as StatReport)))

const empty = (): ShiftSummary => ({ good: 0, reject: 0, reports: 0, runtime: 0, ready: 0, alarm: 0, downtime: 0, notes: [], hasSummary: false })
const rows: MachineDayRow[] = [['A3', 'Automat 3'], ['A4', 'Automat 4']].map(([id, name]) => {
  const row: MachineDayRow = { machineId: id, machineName: name, shifts: { I: empty(), II: empty(), III: empty() }, total: empty() }
  reports.filter(r => r.machine_id === id).forEach(r => [row.shifts[r.shift_type!], row.total].forEach(s => { s.good += r.good_count; s.reject += r.reject_count; s.reports++ }))
  return row
})
const shiftTotals = { I: empty(), II: empty(), III: empty() }
rows.forEach(r => (['I', 'II', 'III'] as const).forEach(s => { shiftTotals[s].good += r.shifts[s].good; shiftTotals[s].reject += r.shifts[s].reject }))

const segments = [
  { id: 'seg1', machine_id: 'A4', shift_type: 'I' as const, assortment: 'KP 150 cm', started_at: '2026-12-07T05:00:00Z', ended_at: '2026-12-07T15:00:00Z', final_good: null, final_reject: null },
  { id: 'seg2', machine_id: 'A4', shift_type: 'II' as const, assortment: 'KP 180 cm', started_at: '2026-12-07T15:40:00Z', ended_at: '2026-12-08T05:00:00Z', final_good: null, final_reject: null },
  { id: 'seg3', machine_id: 'A3', shift_type: 'I' as const, assortment: 'KP 150 cm', started_at: '2026-12-07T05:00:00Z', ended_at: '2026-12-07T23:00:00Z', final_good: null, final_reject: null },
]
const chg = [{ machine_id: 'A4', shift_type: 'II' as const, started_at: '2026-12-07T15:00:00Z', ended_at: '2026-12-07T15:40:00Z' }]
const html = buildDayReportEmail({
  date: saturday ? '2026-12-05' : '2026-12-07', rows, reports, shiftTotals, labels,
  entries: issueEntries(reports, labels),
  runs: assortmentRuns(segments, reports),
  changeovers: changeoverStats(chg),
  changeoverEvents: chg,
  notes: saturday ? [] : [{ shift: 'III', machineId: 'A3', hour: 'cała zmiana', text: 'Zmiana nieprodukcyjna – brak obsady' }],
  christmas: new URLSearchParams(location.search).get('xmas') !== '0',
  hatSrc: await santaHatDataUrl()
})
const frame = document.getElementById('mail') as HTMLIFrameElement
frame.srcdoc = html
;(window as unknown as { __html: string }).__html = html
