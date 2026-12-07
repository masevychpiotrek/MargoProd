import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/lib/dayReportStats.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText
const S = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

const labels = { category: { filtr_plynu: 'Filtr płynu', dren: 'Dren', tasma: 'Taśma / zgrzew (st. 17–19)' }, station: { 30: 'wykrawanie filtra płynu', 20: 'kamera końcowa' } }
const base = { machine_id: 'A4', shift_type: 'I', good_count: 1000, reject_count: 0, target: 1100, downtime_min: 0 }
const rep = (hour, extra = {}) => ({ ...base, hour_start: hour, hour_block: `${String(hour).padStart(2, '0')}:00-${String(hour + 1).padStart(2, '0')}:00`, ...extra })
const downtime = (code, st, min, status, extra = {}) => ({
  downtime_validated_by: 'preset', downtime_category: code, downtime_station: st ? `st_${st}` : null, downtime_min: min,
  downtime_status: status, downtime_reason: `${labels.category[code]} · st. ${st} (x) · ${min} min`, ...extra
})

const reports = [
  rep(6, downtime('filtr_plynu', 30, 15, 'wystepuje_nadal', { downtime_problem_name: 'Filtr się zrywa', downtime_reason: 'Filtr płynu – Filtr się zrywa · st. 30 (wykrawanie filtra płynu) · 15 min. Nowa rolka' })),
  rep(7, downtime('filtr_plynu', 30, 10, 'rozwiazane_operator', { downtime_problem_name: 'Filtr się zrywa' })),
  rep(8, { ...downtime('dren', 3, 30, 'wystepuje_nadal'), reject_count: 40, reject_station: 'st_20', reject_validated_by: 'preset', reject_category: 'tasma', reject_reason: 'Odrzut st. 20 (kamera końcowa) · Taśma' }),
  rep(9, { reject_count: 10, downtime_reason: 'stara notatka pisana ręcznie', downtime_min: 5 }),
]

test('zgłoszenia: obszar, objaw, notatka i stare opisy', () => {
  const entries = S.issueEntries(reports, labels)
  assert.equal(entries.length, 5)
  const first = entries[0]
  assert.equal(first.area, 'Filtr płynu')
  assert.equal(first.symptom, 'Filtr się zrywa')
  assert.equal(first.station, 30)
  assert.equal(first.note, 'Nowa rolka')
  assert.equal(entries[1].note, null, '„st. 30” nie jest końcem zdania')
  const old = entries.find(e => !e.structured)
  assert.equal(old.area, 'Inne / opis operatora')
  assert.equal(old.minutes, 5)
})

test('pareto postojów, odrzut wg kontroli i otwarte problemy', () => {
  const entries = S.issueEntries(reports, labels)
  const areas = S.downtimeByArea(entries)
  assert.deepEqual(areas.map(a => [a.area, a.minutes, a.count]), [['Dren', 30, 1], ['Filtr płynu', 25, 2], ['Inne / opis operatora', 5, 1]])
  const controls = S.rejectByControl(reports, labels)
  assert.deepEqual(controls.map(c => [c.name, c.pieces]), [['St. 20 · kamera końcowa', 40], ['Bez wskazanej kontroli', 10]])
  // Filtr płynu rozwiązany o 7:00 – tylko dren zostaje otwarty
  assert.deepEqual(S.openIssues(entries).map(e => e.area), ['Dren'])
  const reps = S.topSymptoms(entries).filter(s => s.count >= 2)
  assert.equal(reps.length, 1)
  assert.equal(reps[0].minutes, 25)
})

test('KPI dnia', () => {
  const entries = S.issueEntries(reports, labels)
  const k = S.dayKpis(reports, entries, labels)
  assert.equal(k.good, 4000)
  assert.equal(k.reject, 50)
  assert.equal(Math.round(k.efficiencyPct), 91)
  assert.equal(k.downtimeMin, 60)
  assert.equal(k.unresolved, 1)
  assert.equal(k.topArea.area, 'Dren')
  assert.equal(k.topControl.station, 20)
})

test('asortymenty i przezbrojenia', () => {
  const segs = [
    { id: 's1', machine_id: 'A4', shift_type: 'I', assortment: 'KP 150', started_at: '2026-12-07T05:00:00Z', ended_at: '2026-12-07T07:00:00Z', final_good: 9, final_reject: 0 },
    { id: 's2', machine_id: 'A4', shift_type: 'I', assortment: 'KP 180', started_at: '2026-12-07T07:30:00Z', ended_at: null, final_good: null, final_reject: null },
  ]
  const runs = S.assortmentRuns(segs, [rep(6, { segment_id: 's1' }), rep(7, { segment_id: 's1', reject_count: 5 }), rep(9, { segment_id: 's2' })])
  assert.deepEqual(runs.map(r => [r.assortment, r.good, r.reject, r.minutes, r.perHour]), [['KP 150', 2000, 5, 120, 1000], ['KP 180', 1000, 0, null, null]])
  assert.deepEqual(S.assortmentTotals(runs).map(t => t.assortment), ['KP 150', 'KP 180'])
  const ch = S.changeoverStats([{ machine_id: 'A4', started_at: '2026-12-07T07:00:00Z', ended_at: '2026-12-07T07:30:00Z' }])
  assert.deepEqual(ch, [{ machineId: 'A4', count: 1, minutes: 30, running: 0 }])
})

test('okres świąteczny', () => {
  assert.equal(S.isChristmasSeason('2026-12-07'), true)
  assert.equal(S.isChristmasSeason('2027-01-06'), true)
  assert.equal(S.isChristmasSeason('2027-01-07'), false)
  assert.equal(S.isChristmasSeason('2026-11-30'), false)
})

test('weekend bez wymogu przyczyny', () => {
  assert.equal(S.isWeekend('2026-12-05'), true)  // sobota
  assert.equal(S.isWeekend('2026-12-06'), true)  // niedziela
  assert.equal(S.isWeekend('2026-12-07'), false) // poniedziałek
})
