// Raport dnia do wklejenia w Outlooka: tabele + style inline (bez CSS klas, bez SVG w treści).
import { PRODUCTION_DAY_HOURS, compareProductionHours } from '@/lib/utils'
import {
  downtimeByArea, rejectByControl, isWeekend, topSymptoms, openIssues, dayKpis, assortmentTotals,
  type AssortmentRun, type ChangeoverStat, type StatChangeover, type DayShift, type IssueEntry, type IssueLabels, type StatReport
} from '@/lib/dayReportStats'

export type ShiftSummary = {
  good: number; reject: number; reports: number
  runtime: number; ready: number; alarm: number; downtime: number
  notes: string[]
  hasSummary: boolean
}

export type MachineDayRow = {
  machineId: string; machineName: string
  shifts: Record<DayShift, ShiftSummary>
  total: ShiftSummary
}

export interface DayNote { shift: DayShift; machineId: string; hour: string; text: string }

export interface DayEmailInput {
  date: string
  rows: MachineDayRow[]
  reports: StatReport[]
  shiftTotals: Record<DayShift, ShiftSummary>
  entries: IssueEntry[]
  labels: IssueLabels
  runs: AssortmentRun[]
  changeovers: ChangeoverStat[]
  changeoverEvents?: StatChangeover[]
  notes: DayNote[]
  aiRecommendationsHtml?: string
  christmas: boolean
  hatSrc?: string | null
  generatedAt?: Date
}

const SHIFTS: DayShift[] = ['I', 'II', 'III']
const F = 'font-family:Arial,Helvetica,sans-serif'

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))
}
const pieces = (v: number) => Math.round(v).toLocaleString('pl-PL')
const pct = (v: number, digits = 1) => `${v.toFixed(digits).replace('.', ',')}%`
function mins(value: number) {
  const r = Math.max(0, Math.round(value || 0))
  if (!r) return '0 min'
  const h = Math.floor(r / 60), m = r % 60
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' })

// Kolory: zwykły (granat) albo świąteczny (zieleń, czerwień, złoto).
function palette(christmas: boolean) {
  const base = {
    navy: '#142238', gray1: '#F8FAFC', gray2: '#E2E8F0', gray3: '#64748B', gray4: '#94A3B8', white: '#FFFFFF',
    red: '#DC2626', redLt: '#FEF2F2', amber: '#D97706', amberLt: '#FFFBEB', green: '#16A34A', greenLt: '#F0FDF4',
  }
  return christmas
    ? { ...base, headerBg: '#14532D', headerKicker: '#FACC15', headerSub: '#BBF7D0', accent: '#B91C1C', accentLt: '#FEF2F2', accentBr: '#FECACA', bar: '#15803D', bar2: '#B91C1C', thBg: '#14532D' }
    : { ...base, headerBg: '#1E3A5F', headerKicker: '#93C5FD', headerSub: '#BAD4F5', accent: '#2563EB', accentLt: '#EFF6FF', accentBr: '#BFDBFE', bar: '#2563EB', bar2: '#DC2626', thBg: '#142238' }
}

const MACHINE_TINTS = [
  { bg: '#EFF6FF', br: '#BFDBFE', tx: '#1E3A8A', ac: '#2563EB' },
  { bg: '#F0FDFA', br: '#99F6E4', tx: '#134E4A', ac: '#0D9488' },
  { bg: '#FFF7ED', br: '#FED7AA', tx: '#7C2D12', ac: '#EA580C' },
  { bg: '#F5F3FF', br: '#DDD6FE', tx: '#4C1D95', ac: '#7C3AED' },
]
const SHIFT_TINTS: Record<DayShift, { bg: string; tx: string; ac: string }> = {
  I: { bg: '#EEF2FF', tx: '#3730A3', ac: '#4F46E5' },
  II: { bg: '#F0FDFA', tx: '#134E4A', ac: '#0D9488' },
  III: { bg: '#FFF7ED', tx: '#7C2D12', ac: '#EA580C' },
}

function bar(share: number, color: string, track: string) {
  const w = share > 0 ? Math.max(3, Math.min(100, Math.round(share * 100))) : 0
  return `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>
<td height="10" style="height:10px;background:${track};line-height:10px;font-size:1px">${w ? `<table width="${w}%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td height="10" style="height:10px;background:${color};line-height:10px;font-size:1px">&nbsp;</td></tr></table>` : '&nbsp;'}</td>
</tr></table>`
}

export function buildDayReportEmail(input: DayEmailInput): string {
  const { date, rows, reports, shiftTotals, entries, labels, runs, changeovers, changeoverEvents = [], notes, aiRecommendationsHtml, christmas, hatSrc } = input
  const K = palette(christmas)
  const machineName = (id: string) => rows.find(r => r.machineId === id)?.machineName ?? 'Automat'
  const kpi = dayKpis(reports, entries, labels)
  // W weekend raport pokazuje tylko zmiany, na których coś się działo (bez pustych kolumn i opisów).
  const shifts = isWeekend(date)
    ? SHIFTS.filter(sh => rows.some(r => r.shifts[sh].reports || r.shifts[sh].good) || entries.some(e => e.shift === sh) || notes.some(n => n.shift === sh))
    : SHIFTS
  const areas = downtimeByArea(entries)
  const controls = rejectByControl(reports, labels)
  const repeated = topSymptoms(entries, 8).filter(s => s.count >= 2)
  const open = openIssues(entries)
  const assortments = assortmentTotals(runs)
  const changeoverCount = changeovers.reduce((n, c) => n + c.count, 0)
  const changeoverMin = changeovers.reduce((n, c) => n + c.minutes, 0)

  const dateObj = new Date(`${date}T12:00:00`)
  const dateShort = dateObj.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' })
  const dateLong = dateObj.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const generatedAt = (input.generatedAt ?? new Date()).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

  const TH = (extra = '') => `style="background:${K.thBg};color:#fff;padding:8px 10px;font-size:10px;font-weight:bold;letter-spacing:.5px;text-transform:uppercase;${F};border:1px solid ${K.thBg};${extra}"`
  const TD = (extra = '') => `style="background:${K.white};border:1px solid ${K.gray2};padding:8px 10px;color:${K.navy};font-size:12px;${F};vertical-align:middle;${extra}"`
  const muted = (text: string) => `<span style="color:${K.gray3};font-size:11px;${F}">${text}</span>`

  // Numery nadawane na końcu, w kolejności wyświetlania (sekcje budowane są w innej kolejności).
  const SEC = '%%SEC%%'
  const section = (title: string, subtitle = '', color: string = K.accent) => `
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 10px"><tr>
  <td style="border-bottom:2px solid ${color};padding-bottom:7px">
    <span style="font-size:14px;font-weight:bold;color:${color};${F}">${SEC}.&nbsp;&nbsp;${title}</span>
  </td>
</tr></table>${subtitle ? `<p style="margin:0 0 10px;color:${K.gray3};font-size:11px;${F}">${subtitle}</p>` : ''}`

  const rejectColor = (p: number) => p > 5 ? K.red : p > 2 ? K.amber : K.green
  const effColor = (p: number | null) => p === null ? K.gray3 : p >= 95 ? K.green : p >= 85 ? K.amber : K.red

  // ─── KPI ───────────────────────────────────────────────────────────────────
  type Tile = { label: string; value: string; sub: string; color: string; small?: boolean }
  const tiles: Tile[] = [
    { label: 'Produkcja dobra', value: `${pieces(kpi.good)} szt.`, sub: kpi.target ? `cel godzinowy: ${pieces(kpi.target)} szt.` : 'wszystkie zmiany', color: K.navy },
    { label: 'Realizacja celu', value: kpi.efficiencyPct === null ? '–' : pct(kpi.efficiencyPct), sub: 'dobre sztuki / cel godzin z celem', color: effColor(kpi.efficiencyPct) },
    { label: 'Odrzut', value: pct(kpi.rejectPct, 2), sub: `${pieces(kpi.reject)} szt. odrzuconych`, color: rejectColor(kpi.rejectPct) },
    { label: 'Zgłoszony postój', value: mins(kpi.downtimeMin), sub: `${kpi.downtimeEntries} zgłoszeń przestoju`, color: kpi.downtimeMin > 120 ? K.red : kpi.downtimeMin > 45 ? K.amber : K.green },
    {
      label: 'Największa strata czasu', small: true,
      value: kpi.topArea ? escapeHtml(kpi.topArea.area) : 'brak',
      sub: kpi.topArea ? `${mins(kpi.topArea.minutes)} · ${kpi.topArea.count}× · ${pct(kpi.topArea.share * 100, 0)} postoju` : 'bez zgłoszonych przestojów',
      color: K.accent
    },
    {
      label: 'Główne źródło odrzutu', small: true,
      value: kpi.topControl ? escapeHtml(kpi.topControl.name) : 'brak wskazań',
      sub: kpi.topControl ? `${pieces(kpi.topControl.pieces)} szt. · ${pct(kpi.topControl.share * 100, 0)} odrzutu` : 'operatorzy nie wskazali kontroli',
      color: K.accent
    },
    {
      label: 'Zgłoszenia', value: `${kpi.resolved} rozwiązanych`,
      sub: kpi.unresolved ? `${kpi.unresolved} nadal otwartych` : 'brak otwartych problemów',
      color: kpi.unresolved ? K.red : K.green, small: true
    },
    {
      label: 'Asortymenty', value: assortments.length ? `${assortments.length}` : '–',
      sub: changeoverCount ? `${changeoverCount} przezbr. · ${mins(changeoverMin)}` : 'bez przezbrojeń',
      color: K.navy
    },
  ]
  const tileCell = (t: Tile) => `<td width="25%" style="padding:0 4px 8px 0;vertical-align:top">
  <table width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${K.gray1};border:1px solid ${K.gray2};border-top:3px solid ${t.color};padding:10px 12px;height:62px;vertical-align:top;${F}">
    <p style="margin:0 0 4px;font-size:9px;font-weight:bold;color:${K.gray3};text-transform:uppercase;letter-spacing:.5px;${F}">${t.label}</p>
    <p style="margin:0 0 3px;font-size:${t.small ? 13 : 18}px;line-height:1.25;font-weight:bold;color:${t.color};${F}">${t.value}</p>
    <p style="margin:0;font-size:10px;color:${K.gray4};${F}">${t.sub}</p>
  </td></tr></table>
</td>`
  const kpiHtml = `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:6px">
<tr>${tiles.slice(0, 4).map(tileCell).join('')}</tr>
<tr>${tiles.slice(4).map(tileCell).join('')}</tr>
</table>`

  // ─── Wyniki wg zmian ───────────────────────────────────────────────────────
  const shiftCell = (s: ShiftSummary) => {
    if (!s.good && !s.reject) return `${muted('brak produkcji')}`
    const rp = s.good + s.reject > 0 ? s.reject / (s.good + s.reject) * 100 : 0
    return `<span style="font-size:14px;font-weight:bold;color:${K.navy};${F}">${pieces(s.good)}</span><br>`
      + `<span style="font-size:11px;color:${rejectColor(rp)};font-weight:bold;${F}">odrz. ${pieces(s.reject)} · ${pct(rp)}</span>`
  }
  const machineEff = (machineId: string) => {
    const own = reports.filter(r => r.machine_id === machineId && (r.target ?? 0) > 0)
    const target = own.reduce((n, r) => n + (r.target ?? 0), 0)
    return target > 0 ? own.reduce((n, r) => n + r.good_count, 0) / target * 100 : null
  }
  const machineDowntime = (machineId: string) => entries.filter(e => e.machineId === machineId && e.kind === 'downtime').reduce((n, e) => n + e.minutes, 0)
  const prodRows = rows.map((row, i) => {
    const t = MACHINE_TINTS[i % MACHINE_TINTS.length]
    const eff = machineEff(row.machineId)
    return `<tr>
  <td style="background:${t.bg};border:1px solid ${t.br};padding:9px 10px;color:${t.tx};font-weight:bold;font-size:13px;${F}">${escapeHtml(row.machineName)}</td>
  ${shifts.map(s => `<td align="center" style="background:${t.bg};border:1px solid ${t.br};padding:9px 10px;${F}">${shiftCell(row.shifts[s])}</td>`).join('')}
  <td align="center" style="background:${t.bg};border:1px solid ${t.br};padding:9px 10px;font-size:12px;font-weight:bold;color:${effColor(eff)};${F}">${eff === null ? '–' : pct(eff)}<br>${muted(`postój ${mins(machineDowntime(row.machineId))}`)}</td>
  <td align="center" style="background:${t.ac};border:1px solid ${t.ac};padding:9px 10px;color:#fff;font-weight:bold;font-size:15px;${F}">${pieces(row.total.good)}<br><span style="font-size:10px;font-weight:normal">szt.</span></td>
</tr>`
  }).join('')
  const prodTable = `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${F}">
<thead><tr>
  <th align="left" ${TH()}>Automat</th>
  ${shifts.map(s => `<th align="center" ${TH()}>Zmiana ${s}</th>`).join('')}
  <th align="center" ${TH()}>Realizacja celu</th><th align="center" ${TH()}>Razem</th>
</tr></thead>
<tbody>${prodRows}
<tr>
  <td style="background:${K.gray1};border:1px solid ${K.gray2};padding:9px 10px;font-weight:bold;font-size:13px;color:${K.navy};${F}">Łącznie</td>
  ${shifts.map(s => `<td align="center" style="background:${K.gray1};border:1px solid ${K.gray2};padding:9px 10px;${F}">${shiftCell(shiftTotals[s])}</td>`).join('')}
  <td align="center" style="background:${K.gray1};border:1px solid ${K.gray2};padding:9px 10px;font-weight:bold;font-size:12px;color:${effColor(kpi.efficiencyPct)};${F}">${kpi.efficiencyPct === null ? '–' : pct(kpi.efficiencyPct)}</td>
  <td align="center" style="background:${K.accent};border:1px solid ${K.accent};padding:9px 10px;color:#fff;font-weight:bold;font-size:16px;${F}">${pieces(kpi.good)}<br><span style="font-size:10px;font-weight:normal">szt.</span></td>
</tr></tbody></table>`

  // ─── Asortymenty ───────────────────────────────────────────────────────────
  const assortmentHtml = runs.length ? `${section('Asortymenty i przezbrojenia', 'Na podstawie rejestru asortymentów: co było produkowane, jak długo i z jakim wynikiem.')}
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${F}">
<thead><tr>
  <th align="left" ${TH()}>Automat</th><th align="center" ${TH()}>Zm.</th><th align="left" ${TH()}>Asortyment</th>
  <th align="center" ${TH()}>Czas</th><th align="right" ${TH()}>Dobre</th><th align="right" ${TH()}>Odrzut</th><th align="right" ${TH()}>szt./h</th>
</tr></thead><tbody>
${runs.map(r => {
    const rp = r.good + r.reject > 0 ? r.reject / (r.good + r.reject) * 100 : 0
    return `<tr>
  <td ${TD('font-weight:bold')}>${escapeHtml(machineName(r.machineId))}</td>
  <td align="center" ${TD()}>${r.shift ?? '–'}</td>
  <td ${TD('font-weight:bold')}>${escapeHtml(r.assortment)}</td>
  <td align="center" ${TD('white-space:nowrap')}>${clock(r.start)}–${r.end ? clock(r.end) : 'trwa'}<br>${muted(r.minutes !== null ? mins(r.minutes) : 'w toku')}</td>
  <td align="right" ${TD('font-weight:bold')}>${pieces(r.good)}</td>
  <td align="right" ${TD(`color:${rejectColor(rp)}`)}>${pieces(r.reject)}<br>${muted(pct(rp))}</td>
  <td align="right" ${TD()}>${r.perHour !== null ? pieces(r.perHour) : '–'}</td>
</tr>`
  }).join('')}
</tbody></table>
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px"><tr>
  <td style="padding:10px 14px;background:${K.accentLt};border:1px solid ${K.accentBr};border-left:4px solid ${K.accent};font-size:12px;color:${K.navy};line-height:1.7;${F}">
    <strong>Razem wg asortymentu:</strong> ${assortments.map(a => `${escapeHtml(a.assortment)} – <strong>${pieces(a.good)} szt.</strong>`).join(' &bull; ')}
    <br><strong>Przezbrojenia:</strong> ${changeovers.length
      ? changeovers.map(c => `${escapeHtml(machineName(c.machineId))}: ${c.count}× (${mins(c.minutes)}${c.running ? ', jedno w toku' : ''})`).join(' &bull; ')
      : 'brak'}
  </td>
</tr></table>` : ''

  // ─── Gdzie tracimy czas / skąd odrzut ──────────────────────────────────────
  const maxArea = Math.max(1e-9, ...areas.map(a => a.share))
  const areaRows = areas.slice(0, 8).map(a => `<tr>
  <td width="38%" ${TD('font-weight:bold')}>${escapeHtml(a.area)}</td>
  <td width="40%" ${TD()}>${bar(a.share / maxArea, K.bar, K.gray2)}</td>
  <td width="12%" align="right" ${TD('font-weight:bold;white-space:nowrap')}>${mins(a.minutes)}</td>
  <td width="10%" align="right" ${TD('white-space:nowrap')}>${a.count}×</td>
</tr>`).join('')
  const lossHtml = areas.length ? `${section('Gdzie traciliśmy czas', 'Zgłoszone minuty postoju wg obszaru maszyny (z listy przyczyn w raportach godzinowych).')}
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${F}">
<thead><tr><th align="left" ${TH()}>Obszar</th><th align="left" ${TH()}>&nbsp;</th><th align="right" ${TH()}>Minuty</th><th align="right" ${TH()}>Razy</th></tr></thead>
<tbody>${areaRows}</tbody></table>` : ''

  const maxControl = Math.max(1e-9, ...controls.map(c => c.share))
  const controlRows = controls.slice(0, 8).map(c => `<tr>
  <td width="38%" ${TD(`font-weight:bold;${c.station === null ? `color:${K.gray3}` : ''}`)}>${escapeHtml(c.name)}</td>
  <td width="40%" ${TD()}>${bar(c.share / maxControl, c.station === null ? K.gray4 : K.bar2, K.gray2)}</td>
  <td width="12%" align="right" ${TD('font-weight:bold;white-space:nowrap')}>${pieces(c.pieces)} szt.</td>
  <td width="10%" align="right" ${TD('white-space:nowrap')}>${pct(c.share * 100, 0)}</td>
</tr>`).join('')
  const rejectHtml = controls.length ? `${section('Skąd pochodzi odrzut', 'Odrzucone sztuki wg stacji kontrolnej wskazanej przez operatora.')}
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${F}">
<thead><tr><th align="left" ${TH()}>Kontrola</th><th align="left" ${TH()}>&nbsp;</th><th align="right" ${TH()}>Sztuki</th><th align="right" ${TH()}>%</th></tr></thead>
<tbody>${controlRows}</tbody></table>` : ''

  const stationLabel = (st: number | null) => st === null ? '–' : `st. ${st}${labels.station[st] ? `<br>${muted(escapeHtml(labels.station[st]))}` : ''}`
  const repeatedHtml = repeated.length ? `${section('Powtarzające się problemy', 'Ten sam obszar, objaw i stacja zgłoszone co najmniej dwa razy w ciągu dnia.')}
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${F}">
<thead><tr><th align="left" ${TH()}>Problem</th><th align="left" ${TH()}>Stacja</th><th align="center" ${TH()}>Razy</th><th align="right" ${TH()}>Strata</th><th align="left" ${TH()}>Automat / godziny</th></tr></thead>
<tbody>${repeated.map(s => `<tr>
  <td ${TD()}><strong>${s.kind === 'downtime' ? 'Postój' : 'Odrzut'}: ${escapeHtml(s.area)}</strong>${s.symptom ? `<br>${muted(escapeHtml(s.symptom))}` : ''}</td>
  <td ${TD('white-space:nowrap')}>${stationLabel(s.station)}</td>
  <td align="center" ${TD(`font-weight:bold;font-size:14px;color:${s.count >= 3 ? K.red : K.amber}`)}>${s.count}×</td>
  <td align="right" ${TD('white-space:nowrap')}>${s.kind === 'downtime' ? mins(s.minutes) : `${pieces(s.pieces)} szt.`}</td>
  <td ${TD()}>${escapeHtml(s.machineIds.map(machineName).join(', '))}<br>${muted(escapeHtml(s.hours.slice(0, 6).join(', ') + (s.hours.length > 6 ? '…' : '')))}</td>
</tr>`).join('')}</tbody></table>` : ''

  // ─── Przyrost godzinowy ────────────────────────────────────────────────────
  const machineIds = Array.from(new Set(reports.map(r => r.machine_id)))
  const hours = PRODUCTION_DAY_HOURS.filter(h => reports.some(r => r.hour_start === h))
  const goodAt = (id: string, h: number) => reports.filter(r => r.machine_id === id && r.hour_start === h).reduce((n, r) => n + r.good_count, 0)
  const rejAt = (id: string, h: number) => reports.filter(r => r.machine_id === id && r.hour_start === h).reduce((n, r) => n + r.reject_count, 0)
  const maxGood = Math.max(1, ...hours.flatMap(h => machineIds.map(id => goodAt(id, h))))
  const hourlyHtml = hours.length && machineIds.length ? `${section('Przyrost godzinowy', 'Dobre sztuki w każdej godzinie; pasek pokazuje wynik względem najlepszej godziny dnia.')}
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${F}">
<thead><tr><th align="left" ${TH('white-space:nowrap')}>Godzina</th>${machineIds.map((id, i) => {
    const t = MACHINE_TINTS[Math.max(0, rows.findIndex(r => r.machineId === id)) % MACHINE_TINTS.length] ?? MACHINE_TINTS[i % 4]
    return `<th align="center" style="background:${t.ac};color:#fff;padding:8px 10px;font-size:11px;font-weight:bold;${F};border:1px solid ${t.ac}">${escapeHtml(machineName(id))}</th>`
  }).join('')}</tr></thead>
<tbody>${hours.map((h, idx) => {
    const label = reports.find(r => r.hour_start === h)?.hour_block ?? `${String(h).padStart(2, '0')}:00`
    return `<tr><td style="background:${idx % 2 ? K.white : K.gray1};border:1px solid ${K.gray2};padding:6px 10px;font-size:11px;font-weight:bold;color:${K.navy};white-space:nowrap;${F}">${escapeHtml(label)}</td>${machineIds.map(id => {
      const t = MACHINE_TINTS[Math.max(0, rows.findIndex(r => r.machineId === id)) % MACHINE_TINTS.length]
      const g = goodAt(id, h), rj = rejAt(id, h)
      const dt = entries.filter(e => e.machineId === id && e.hourStart === h && e.kind === 'downtime').reduce((n, e) => n + e.minutes, 0)
      return `<td align="center" style="background:${t.bg};border:1px solid ${t.br};padding:6px 8px;${F}">
  <div style="font-size:12px;font-weight:bold;color:${t.tx};${F}">${g ? pieces(g) : '–'}</div>
  <div style="margin-top:3px">${bar(g / maxGood, t.ac, K.gray2)}</div>
  <div style="margin-top:2px;font-size:10px;color:${rj || dt ? K.red : K.gray4};${F}">${[rj ? `odrz. ${pieces(rj)}` : '', dt ? `postój ${dt} min` : ''].filter(Boolean).join(' · ') || '&nbsp;'}</div>
</td>`
    }).join('')}</tr>`
  }).join('')}</tbody></table>` : ''

  // ─── Przebieg zmian: zdania składane z danych (bez AI – nic nie zostanie dopisane) ─
  // Progi zdania otwierającego: postój > 30 min, odrzut > 3% albo problem nadal występuje.
  const DISTURBED_DOWNTIME_MIN = 30
  const DISTURBED_REJECT_PCT = 3
  type Group = {
    kind: IssueEntry['kind']; other: boolean; area: string; symptom: string | null; text: string; station: number | null
    hours: string[]; minutes: number; pieces: number; actions: string[]; resolved: boolean | null; notes: string[]
  }
  const groupEntries = (list: IssueEntry[]): Group[] => {
    const map = new Map<string, Group>()
    list.forEach(e => {
      const other = !e.structured || e.area === 'Inne / opis operatora'
      const text = e.note || e.text || e.area
      const key = other ? `${e.kind}|${e.hour}|${text}` : `${e.kind}|${e.area}|${e.symptom ?? ''}|${e.station ?? ''}`
      const g = map.get(key) ?? {
        kind: e.kind, other, area: e.area.replace(/\s*\(st\.[^)]*\)\s*$/, ''), symptom: e.symptom, text, station: e.station,
        hours: [], minutes: 0, pieces: 0, actions: [], resolved: null, notes: []
      }
      g.hours.push(e.hour.slice(0, 5)); g.minutes += e.minutes; g.pieces += e.pieces
      if (e.action && e.action !== 'Bez działań' && !g.actions.includes(e.action)) g.actions.push(e.action)
      if (e.resolved !== null) g.resolved = e.resolved
      if (!other && e.note && !g.notes.includes(e.note)) g.notes.push(e.note)
      map.set(key, g)
    })
    return Array.from(map.values())
  }
  const stationPhrase = (st: number | null) => st ? `st. ${st}${labels.station[st] ? ` (${escapeHtml(labels.station[st])})` : ''}` : ''
  const timesPhrase = (n: number) => n === 1 ? '' : n === 2 ? 'dwukrotnie' : `${n}-krotnie`
  const issuePhrase = (g: Group) => {
    const cause = g.area === 'Przyczyna nieustalona'
      ? 'przyczyna nieustalona'
      : `<strong>${escapeHtml(g.area)}</strong>${g.symptom ? ` – ${escapeHtml(g.symptom.toLowerCase())}` : ''}`
    const what = g.other
      ? `${g.kind === 'reject' ? 'odrzut: ' : ''}${escapeHtml(g.text.replace(/[.\s]+$/, ''))}`
      : g.kind === 'reject'
        ? `odrzut${g.station ? ` na kontroli ${stationPhrase(g.station)}` : ''}: ${cause}`
        : cause
    const details = [
      g.kind === 'reject' ? '' : stationPhrase(g.station),
      timesPhrase(g.hours.length) ? `${timesPhrase(g.hours.length)}, godz. ${g.hours.join(', ')}` : `godz. ${g.hours[0]}`,
      g.kind === 'downtime' ? (g.minutes ? `${g.hours.length > 1 ? 'łącznie ' : ''}${g.minutes} min postoju` : '') : (g.pieces ? `${pieces(g.pieces)} szt.` : '')
    ].filter(Boolean).join(', ')
    const action = g.actions.length ? escapeHtml(g.actions.join(', ').toLowerCase()) : ''
    const outcome = g.resolved === true
      ? `<span style="color:${K.green}">rozwiązane</span>${action ? ` (${action})` : ''}`
      : g.resolved === false
        ? `<span style="color:${K.red};font-weight:bold">problem nadal występuje</span>${action ? ` mimo działań (${action})` : ''}`
        : action ? `wykonano: ${action}` : ''
    const note = g.notes.length ? ` <em style="color:${K.gray3}">Operator: ${escapeHtml(g.notes.join('; '))}</em>` : ''
    return `${what} (${details})${outcome ? ` – ${outcome}` : ''}.${note}`
  }
  const runsOf = (machineId: string) => runs.filter(r => r.machineId === machineId)
  const changeoverPhrase = (c: StatChangeover) => {
    const t = Date.parse(c.started_at)
    const before = runsOf(c.machine_id).filter(r => r.end && Date.parse(r.end) <= t + 60000).at(-1)
    const after = runsOf(c.machine_id).find(r => Date.parse(r.start) >= t - 60000)
    const fromTo = before && after ? ` z ${escapeHtml(before.assortment)} na ${escapeHtml(after.assortment)}`
      : after ? ` na ${escapeHtml(after.assortment)}` : ''
    return c.ended_at
      ? `W godz. ${clock(c.started_at)}–${clock(c.ended_at)} wykonano przezbrojenie${fromTo} (${mins((Date.parse(c.ended_at) - t) / 60000)}).`
      : `Od godz. ${clock(c.started_at)} trwa przezbrojenie${fromTo}.`
  }
  const P = (html: string, extra = '') => `<p style="margin:0 0 4px;font-size:13px;line-height:1.65;color:${K.navy};${F};${extra}">${html}</p>`
  const shiftsHtml = shifts.map(shift => {
    const st = shiftTotals[shift]
    const tint = SHIFT_TINTS[shift]
    const rp = st.good + st.reject > 0 ? st.reject / (st.good + st.reject) * 100 : 0
    const shiftDowntime = entries.filter(e => e.shift === shift && e.kind === 'downtime').reduce((n, e) => n + e.minutes, 0)
    const blocks = rows.map((row, i) => {
      const s = row.shifts[shift]
      const t = MACHINE_TINTS[i % MACHINE_TINTS.length]
      const own = entries.filter(e => e.shift === shift && e.machineId === row.machineId)
        .sort((a, b) => compareProductionHours(a.hourStart, b.hourStart) || (a.kind === 'downtime' ? -1 : 1))
      const ownNotes = notes.filter(n => n.shift === shift && n.machineId === row.machineId)
      const ownChangeovers = changeoverEvents.filter(c => c.machine_id === row.machineId && c.shift_type === shift)
      const ownRuns = runsOf(row.machineId).filter(r => r.shift === shift)
      const name = `<strong style="color:${t.ac}">${escapeHtml(row.machineName)}:</strong> `
      const notesText = ownNotes.length ? ` <em style="color:${K.gray3}">${ownNotes.map(n => escapeHtml(n.text.replace(/[.\s]+$/, ''))).join('. ')}.</em>` : ''

      if (!s.reports && !s.good && !own.length) {
        return `<div style="margin:0 0 10px;padding-left:10px;border-left:3px solid ${K.gray2}">${P(`${name}Automat nie pracował – brak wpisów w systemie.${notesText}`, `color:${K.gray3}`)}</div>`
      }
      const mrp = s.good + s.reject > 0 ? s.reject / (s.good + s.reject) * 100 : 0
      const dt = own.filter(e => e.kind === 'downtime').reduce((n, e) => n + e.minutes, 0)
      const groups = groupEntries(own)
      const stillOpen = groups.some(g => g.resolved === false)
      const disturbed = dt > DISTURBED_DOWNTIME_MIN || mrp > DISTURBED_REJECT_PCT || stillOpen
      const figures = `${pieces(s.good)} szt., odrzut ${pct(mrp)}${dt ? `, zgłoszony postój ${mins(dt)}` : ''}`
      const opening = disturbed
        ? `Produkcja przebiegała z zakłóceniami (${figures}).`
        : `Produkcja przebiegała prawidłowo (${figures}).`
      const assortment = ownRuns.length === 1 && !ownChangeovers.length ? ` Asortyment: ${escapeHtml(ownRuns[0].assortment)}.` : ''
      const changeovers = ownChangeovers.map(changeoverPhrase).join(' ')
      const issues = !groups.length
        ? ' Nie zgłoszono zakłóceń.'
        : groups.length === 1
          ? ` W trakcie zmiany odnotowano: ${issuePhrase(groups[0])}`
          : ' W trakcie zmiany odnotowano:'
      const list = groups.length > 1
        ? `<ul style="margin:2px 0 4px 18px;padding:0">${groups.map(g => `<li style="margin:0 0 2px;font-size:13px;line-height:1.6;color:${K.navy};${F}">${issuePhrase(g)}</li>`).join('')}</ul>`
        : ''
      return `<div style="margin:0 0 10px;padding-left:10px;border-left:3px solid ${t.ac}">
${P(`${name}${opening}${assortment}${changeovers ? ` ${changeovers}` : ''}${issues}${groups.length > 1 ? '' : notesText}`)}${list}${groups.length > 1 && notesText ? P(notesText.trim()) : ''}
</div>`
    }).join('')
    return `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0 8px"><tr>
<td style="background:${tint.bg};border:1px solid ${tint.ac};border-left:5px solid ${tint.ac};padding:7px 12px;${F}">
  <span style="font-size:12px;font-weight:bold;color:${tint.tx};text-transform:uppercase;letter-spacing:.4px;${F}">Zmiana ${shift}</span>
  <span style="font-size:11px;color:${tint.tx};${F}">&nbsp;·&nbsp; ${pieces(st.good)} szt. &bull; odrzut ${pct(rp)} &bull; postój ${mins(shiftDowntime)}</span>
</td></tr></table>${blocks}`
  }).join('')

  // ─── Do przekazania ────────────────────────────────────────────────────────
  const handover: string[] = [
    ...open.map(e => `<strong>${escapeHtml(machineName(e.machineId))}</strong> – ${e.kind === 'downtime' ? 'postój' : 'odrzut'}: ${escapeHtml(e.area)}${e.symptom ? ` (${escapeHtml(e.symptom)})` : ''}${e.station ? `, st. ${e.station}` : ''} – <span style="color:${K.red};font-weight:bold">nadal występuje</span> (ostatni wpis: zm. ${e.shift ?? '?'}, ${escapeHtml(e.hour)}).`),
    ...topSymptoms(entries, 8).filter(s => s.count >= 3 && !open.some(o => o.area === s.area && o.station === s.station))
      .map(s => `<strong>${escapeHtml(s.machineIds.map(machineName).join(', '))}</strong> – ${escapeHtml(s.area)}${s.symptom ? ` (${escapeHtml(s.symptom)})` : ''}${s.station ? `, st. ${s.station}` : ''} powtarza się ${s.count}× ${s.kind === 'downtime' ? `(${mins(s.minutes)})` : `(${pieces(s.pieces)} szt.)`} – do analizy przyczyny źródłowej.`)
  ]
  const handoverHtml = handover.length || aiRecommendationsHtml ? `${section('Do przekazania na kolejną zmianę', '', K.amber)}
<table width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="background:${K.amberLt};border:1px solid #FDE68A;border-left:4px solid ${K.amber};padding:12px 16px;font-size:12px;color:${K.navy};line-height:1.7;${F}">
  ${handover.length ? `<ul style="margin:0 0 0 18px;padding:0">${handover.map(h => `<li style="margin-bottom:4px;${F}">${h}</li>`).join('')}</ul>` : ''}
  ${aiRecommendationsHtml ? `<p style="margin:${handover.length ? '10px' : '0'} 0 4px;font-size:10px;font-weight:bold;color:${K.amber};text-transform:uppercase;letter-spacing:.5px;${F}">Zalecenia</p>${aiRecommendationsHtml}` : ''}
</td></tr></table>` : ''

  // ─── Nagłówek (świąteczny z czapką Mikołaja) ───────────────────────────────
  const stripe = christmas
    ? `<tr><td style="padding:0;line-height:6px;font-size:1px"><table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>${Array.from({ length: 24 }, (_, i) =>
      `<td height="6" style="height:6px;background:${i % 2 ? '#FFFFFF' : '#DC2626'};line-height:6px;font-size:1px">&nbsp;</td>`).join('')}</tr></table></td></tr>`
    : ''
  const hatCell = christmas
    ? `<td width="86" valign="top" style="padding:0 0 0 6px;vertical-align:top;width:86px">${hatSrc
      ? `<img src="${hatSrc}" width="80" height="68" alt="🎅" style="display:block;border:0;width:80px;height:68px">`
      : `<div style="font-size:46px;line-height:60px;padding:4px 0 0 10px">🎅</div>`}</td>`
    : ''
  const header = `<tr><td style="background:${K.headerBg};padding:0">
  <table width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    ${hatCell}
    <td style="padding:18px ${christmas ? '10px' : '28px'} 18px ${christmas ? '6px' : '28px'};vertical-align:middle">
      <p style="margin:0;font-size:10px;font-weight:bold;color:${K.headerKicker};text-transform:uppercase;letter-spacing:1.2px;${F}">Margomed S.A.</p>
      <p style="margin:4px 0 0;font-size:18px;font-weight:bold;color:#fff;${F}">Wydział Montażu Automatycznego</p>
      <p style="margin:4px 0 0;font-size:12px;color:${K.headerSub};${F}">Raport produkcyjny &bull; ${dateLong}</p>
    </td>
    <td align="right" style="padding:18px 24px;vertical-align:middle;white-space:nowrap">
      ${christmas ? `<p style="margin:0 0 6px;font-size:16px;letter-spacing:6px;color:#DCFCE7;${F}">❄ ✦ ❄</p>` : ''}
      <table cellpadding="0" cellspacing="0" border="0" align="right"><tr>
        <td width="34" height="34" align="center" valign="middle" style="background:#0F172A;border:1px solid #C9A84C;color:#C9A84C;font-size:11px;font-weight:bold;${F}">ML</td>
        <td style="padding-left:8px;text-align:left">
          <p style="margin:0;font-size:10px;color:${K.headerKicker};${F}">System</p>
          <p style="margin:2px 0 0;font-size:12px;font-weight:bold;color:#fff;${F}">MargoLine</p>
        </td>
      </tr></table>
    </td>
  </tr></table>
</td></tr>${stripe}`

  const intro = `<p style="margin:0 0 18px;font-size:14px;line-height:1.8;color:${K.navy};${F}">
  Szanowni Państwo,<br>
  w załączeniu przekazuję raport z wyników produkcyjnych oraz zestawienie kluczowych zdarzeń na Wydziale Montażu Automatycznego z dnia <strong>${dateShort}&nbsp;r.</strong>${christmas ? ' 🎄' : ''}
</p>`

  const body = [
    intro,
    kpiHtml,
    section('Wyniki produkcyjne według zmian'),
    prodTable,
    assortmentHtml,
    lossHtml,
    rejectHtml,
    repeatedHtml,
    hourlyHtml,
    section('Przebieg zmian'),
    shiftsHtml,
    handoverHtml,
  ].join('\n').split(SEC).reduce((acc, part, i) => i ? `${acc}${i}${part}` : part, '')

  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="${F};color:${K.navy};margin:0;padding:0;background:#ffffff">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td style="padding:0">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${K.white};border-bottom:1px solid ${K.gray2}">
${header}
<tr><td style="padding:22px 26px 30px">
${body}
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px"><tr>
  <td style="border-top:1px solid ${K.gray2};padding-top:16px">
    <p style="margin:0 0 6px;font-size:13px;color:${K.navy};${F}">W przypadku dodatkowych pytań lub wątpliwości pozostaję do dyspozycji.</p>
    <p style="margin:0;font-size:13px;color:${K.navy};${F}">Pozdrawiam,<br><strong>Petro Masevych</strong></p>
    ${christmas ? `<p style="margin:14px 0 0;font-size:13px;font-weight:bold;color:${K.accent};${F}">🎄 Wesołych Świąt! 🎁</p>` : ''}
  </td>
</tr></table>
</td></tr>
${stripe}
<tr><td style="background:${K.gray1};border-top:1px solid ${K.gray2};padding:12px 26px">
  <p style="margin:0;font-size:10px;color:${K.gray4};${F}">Wygenerowano automatycznie przez system MargoLine &bull; ${generatedAt} &bull; Dane za dzień ${dateShort}</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`
}

// ─── Czapka Mikołaja jako PNG (Outlook nie pokazuje SVG) ─────────────────────
const SANTA_HAT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="136" viewBox="0 0 160 136">
<defs>
  <linearGradient id="red" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F87171"/><stop offset=".45" stop-color="#DC2626"/><stop offset="1" stop-color="#7F1D1D"/></linearGradient>
  <radialGradient id="fur" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".7" stop-color="#F1F5F9"/><stop offset="1" stop-color="#CBD5E1"/></radialGradient>
</defs>
<g transform="rotate(-18 80 80)">
  <path d="M30 100 C 36 62, 62 28, 104 22 C 126 19, 138 34, 134 58 C 126 46, 114 42, 104 50 C 114 66, 118 84, 120 100 Z" fill="url(#red)"/>
  <path d="M52 92 C 58 66, 76 44, 100 34" stroke="#FCA5A5" stroke-width="4" fill="none" stroke-linecap="round" opacity=".55"/>
  <rect x="18" y="92" width="116" height="28" rx="14" fill="url(#fur)" stroke="#E2E8F0" stroke-width="1.5"/>
  <g fill="#E2E8F0" opacity=".9"><circle cx="34" cy="104" r="3"/><circle cx="52" cy="110" r="2.5"/><circle cx="72" cy="102" r="3"/><circle cx="92" cy="110" r="2.5"/><circle cx="112" cy="103" r="3"/><circle cx="124" cy="111" r="2"/></g>
  <circle cx="134" cy="62" r="15" fill="url(#fur)" stroke="#E2E8F0" stroke-width="1.5"/>
</g>
</svg>`

export function santaHatSvg() { return SANTA_HAT_SVG }

export async function santaHatDataUrl(): Promise<string | null> {
  if (typeof document === 'undefined') return null
  try {
    const img = new Image()
    const loaded = new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('hat')) })
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SANTA_HAT_SVG)}`
    await loaded
    const canvas = document.createElement('canvas')
    canvas.width = 160; canvas.height = 136
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, 160, 136)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}
