import { test, expect, type Page } from '@playwright/test'

test.use({ timezoneId: 'Europe/Warsaw' })
const DAY = '2026-12-21'
const at = (time: string) => `${DAY}T${time}:00+01:00`
const machine = (id: string, name: string, volume_ml: number) => ({ id, name, volume_ml, code: id, is_active: true })
const session = (id: string, m: any, shift_type: string, from: string, to: string | null, operator: string, product: string, extra = {}) => ({
  id, machine_id: m.id, machine: m, shift_type, session_date: DAY, started_at: at(from), ended_at: to && at(to), auto_closed_at: null,
  total_good: 0, total_reject: 0, total_runtime_min: null, total_downtime_min: null, plan_qty: null, summary_notes: null,
  operator: { full_name: operator }, assortment: { name: product }, ...extra })
const entry = (id: string, session_id: string, time: string, good_qty: number, reject_qty: number, name: string, notes: string | null = null) =>
  ({ id, session_id, recorded_at: at(time), good_qty, reject_qty, notes, assortment: { name } })

function fixture() {
  const m2 = machine('m2', 'Automat 2 ml', 2), m5 = machine('m5', 'Automat 5 ml', 5), m10 = machine('m10', 'Automat 10 ml', 10), m50 = machine('m50', 'Automat 50 ml', 50)
  return {
    sa_machines: [m2, m5, m10, m50],
    sa_sessions: [
      session('a', m2, 'I', '06:00', '14:00', 'Anna Kowalska', '2 ml Nominał', { total_good: 18000, total_reject: 360, total_runtime_min: 390, total_downtime_min: 90, plan_qty: 20000, summary_notes: 'Zmiana bez uwag końcowych' }),
      session('b', m2, 'II', '14:00', '22:00', 'Jan Nowak', '2 ml Standard', { total_good: 21000, total_reject: 200, total_runtime_min: 480, total_downtime_min: 0, plan_qty: 20000 }),
      session('c', m5, 'I', '06:10', '14:00', 'Ewa Lis', '5 ml Nominał', { total_runtime_min: 0, total_downtime_min: 470 }),
      session('d', m50, 'II', '14:00', '23:00', 'Piotr Wilk', '50 ml', { total_good: 4000, total_reject: 100, total_runtime_min: 540, total_downtime_min: 0, auto_closed_at: at('23:00') })
    ],
    sa_production_entries: [
      entry('e1', 'a', '10:00', 9000, 160, '2 ml Nominał', 'Ustawiono nadruk'), entry('e2', 'a', '13:55', 9000, 200, '2 ml Standard'),
      entry('e3', 'b', '21:55', 21000, 200, '2 ml Standard'), entry('e4', 'd', '21:50', 4000, 100, '50 ml')
    ],
    sa_downtime_events: [
      { id: 'd1', session_id: 'a', started_at: at('08:00'), ended_at: at('09:00'), description: 'Zacięcie podajnika', actions_taken: 'Wymiana sprężyny', category: { name: 'Awaria mechaniczna', code: 'MECH_FAILURE' } },
      { id: 'd2', session_id: 'c', started_at: at('06:10'), ended_at: at('14:00'), description: null, actions_taken: null, category: { name: 'Brak korpusów', code: 'NO_BODIES' } }
    ],
    sa_changeovers: [{ id: 'c1', session_id: 'a', started_at: at('10:00'), ended_at: at('10:30'), reason: 'Plan', from_assortment: { name: '2 ml Nominał' }, to_assortment: { name: '2 ml Standard' } }],
    sa_failure_reports: [{ session_id: 'a', reported_at: at('08:00'), component_name: null, symptoms: 'Zacięcie podajnika', priority: 'medium' }],
    sa_quality_issues: [],
    sa_handovers: [{ session_id: 'a', created_at: at('14:00'), comment: 'Zmiana bez uwag końcowych' }]
  } as Record<string, any[]>
}

async function open(page: Page, tables: Record<string, any[]>, now = `2026-12-22T10:00:00+01:00`) {
  const state = { fail: false, errors: [] as string[] }
  page.on('pageerror', e => state.errors.push(e.message))
  await page.clock.setFixedTime(new Date(now))
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(route.request().url())
    const name = url.pathname.split('/').pop()!
    if (state.fail && name === 'sa_downtime_events') return route.fulfill({ status: 403, headers, body: JSON.stringify({ message: 'Brak dostępu testowego' }) })
    let rows = tables[name] ?? []
    const day = url.searchParams.get('session_date')
    if (day) rows = rows.filter(r => `eq.${r.session_date}` === day)
    return route.fulfill({ status: 200, headers, body: JSON.stringify(rows) })
  })
  await page.goto('/tests/syringe-day-report.html#/?line=sa')
  await expect(page.getByRole('heading', { name: 'Raport dnia · Linie strzykawkowe' })).toBeVisible()
  return state
}
const card = (page: Page, title: string) => page.locator('.card').filter({ has: page.locator('.card-title', { hasText: title }) })

test('shows what worked, what stood and why', async ({ page }, info) => {
  const state = await open(page, fixture())
  const kpi = (label: string) => page.locator('.kpi-card').filter({ has: page.locator('.kpi-label', { hasText: label }) })
  await expect(kpi('Produkcja łącznie')).toContainText(/43\s000 szt/)
  await expect(kpi('Produkcja łącznie')).toContainText('98% planu')
  await expect(kpi('Automaty')).toContainText('2 z 4')
  await expect(kpi('Rozliczone zmiany')).toContainText('4 z 4')
  await expect(page.getByText('Nie pracowały (1):').locator('..')).toContainText('Automat 10 ml')
  await expect(page.getByText('Zmiana zapisana, ale bez produkcji (1):').locator('..')).toContainText('Automat 5 ml')
  await expect(page.getByText(/zamknięte automatycznie przez system: 1/)).toBeVisible()
  await expect(page.getByRole('img', { name: 'Automat 10 ml: nie pracował' })).toBeVisible()
  await expect(page.getByRole('img', { name: /^Automat 2 ml: praca 14h 30min \| przezbr\. 30min \| postój 1h 00min/ })).toBeVisible()
  const reasons = card(page, 'Dlaczego stały')
  await expect(reasons).toContainText('Brak korpusów')
  await expect(reasons).toContainText('7h 50min')
  await expect(card(page, 'Asortymenty')).toContainText(/2 ml Standard\s*30\s000 szt/)
  // The stop created by a failure report and the handover comment appear once.
  await expect(page.getByText(/Zacięcie podajnika/)).toHaveCount(1)
  await expect(page.getByText(/Zmiana bez uwag końcowych/)).toHaveCount(1)
  await expect(page.getByRole('columnheader', { name: 'Zmiana III' })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('day.png'), fullPage: true })
  expect(state.errors).toEqual([])
})

test('email and export keep the chosen day; the switch returns to IS PRO', async ({ page }) => {
  await open(page, fixture())
  await page.getByRole('button', { name: '← Poprzedni' }).click()
  await expect(page.getByLabel('Dzień raportu')).toHaveValue('2026-12-20')
  await expect(page.getByText('Nie pracowały (4):')).toBeVisible()
  await page.getByRole('button', { name: 'Generuj email', exact: true }).click()
  await expect(page.locator('input[type=date]')).toHaveValue('2026-12-20')
  await page.getByRole('button', { name: '← Wróć do raportu dnia' }).click()
  await page.getByRole('button', { name: 'Eksport danych', exact: true }).click()
  await expect(page.locator('input[type=date]')).toHaveValue('2026-12-20')
  await expect(page.getByRole('button', { name: 'XLSX' })).toBeVisible()
  await page.getByRole('button', { name: 'IS PRO', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Raport dnia · IS PRO' })).toBeVisible()
})

test('open shift is live, shift III is not lost, a failed read is reported', async ({ page }) => {
  const tables = fixture()
  Object.assign(tables.sa_sessions[1], { ended_at: null, total_runtime_min: 1, total_downtime_min: 1 })
  tables.sa_downtime_events.push({ id: 'd3', session_id: 'b', started_at: at('17:00'), ended_at: null, description: null, actions_taken: null, category: { name: 'Oczekiwanie na UR', code: 'WAIT_MAINT' } })
  tables.sa_sessions.push(session('n', tables.sa_machines[2], 'III', '22:00', '23:00', 'Nocny Operator', '10 ml', { total_good: 500 }))
  const state = await open(page, tables, at('18:00'))
  await page.getByRole('button', { name: 'Następny →' }).click()
  await expect(page.getByText('Zmiana otwarta · Oczekiwanie na UR').first()).toBeVisible()
  await expect(page.getByRole('row', { name: /Automat 2 ml/ })).toContainText('praca 3h 00min')
  await expect(page.getByRole('columnheader', { name: 'Zmiana III' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Automat 10 ml/ })).toContainText('500 szt')
  state.fail = true
  await page.getByRole('button', { name: 'Odśwież', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Brak dostępu testowego')
})
