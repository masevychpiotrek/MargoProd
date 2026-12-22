import { test, expect, type Page } from '@playwright/test'

type Row = Record<string, any>
const KEYS = ['Komora', 'Igła', 'Zatyczka', 'Filtr płynu', 'Filtr powietrza', 'Osłonka igły', 'Mieszanina']

// Atrapa bazy z zasadami migracji 101 (same zasady testuje chamber-production-db.test.mjs).
async function mockDb(page: Page, enabled = true) {
  const db = { runs: [] as Row[], mounted: new Map<string, string>(), containers: [] as Row[], calls: [] as Row[] }
  await page.addInitScript(() => { window.print = () => undefined })
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(req.url()), name = url.pathname.split('/').pop()!
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const reply = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    const ok = (v: unknown) => route.fulfill({ headers, body: JSON.stringify(v) })
    const now = new Date().toISOString()
    if (url.pathname.includes('/rpc/')) {
      const b = req.postDataJSON(); db.calls.push({ name, ...b })
      if (name === 'chamber_run_start') { const r = { id: 'r1', machine_id: b.p_machine, operator_id: 'u1', shift_type: b.p_shift, started_at: now, ended_at: null }; db.runs.push(r); return ok(r) }
      if (name === 'chamber_run_end') { db.runs.forEach(r => { r.ended_at = now }); return ok(null) }
      if (name === 'chamber_status') return ok([{ production_day: 41, pieces_per_container: 500, next_series: [1, 2].map(n => `041${String(db.containers.length + n).padStart(2, '0')}`) }])
      if (name === 'chamber_component_set') {
        const open = db.containers.filter(c => !c.closed_at)
        open.forEach(c => c.batches.push({ component_key: b.p_key, batch_number: b.p_batch, from_start: false, added_at: now }))
        db.mounted.set(b.p_key, b.p_batch); return ok(open.length)
      }
      if (name === 'chamber_containers_start') {
        const made = b.p_sides.map((side: string) => {
          const c = { id: `c${db.containers.length + 1}`, machine_id: 'a3', side, series_number: `041${String(db.containers.length + 1).padStart(2, '0')}`, shift_type: 'I', created_at: now, closed_at: null, quantity: null, reprint_count: 0,
            container_no: db.containers.length + 1, operator: { full_name: 'Jan Kowalski' }, machine: { name: 'Automat 3', code: 'A3' },
            batches: [...db.mounted].map(([component_key, batch_number]) => ({ component_key, batch_number, from_start: true, added_at: now })) }
          db.containers.push(c); return c
        })
        return ok(made)
      }
      if (name === 'chamber_container_close') { const c = db.containers.find(x => x.id === b.p_container)!; c.closed_at = now; c.quantity = b.p_quantity; return ok(c) }
      return ok(null)
    }
    if (name === 'machines') return reply([{ id: 'a3', name: 'Automat 3', code: 'A3', target_per_hour: 3200 }])
    if (name === 'chamber_machine_settings') return reply(enabled ? [{ machine_id: 'a3', enabled: true, current_day: 41, pieces_per_container: 500, series_prefix: null }] : [])
    if (name === 'chamber_runs') return reply(db.runs.filter(r => !r.ended_at))
    if (name === 'chamber_machine_components') return reply([...db.mounted].map(([component_key, batch_number]) => ({ component_key, batch_number })))
    if (name === 'chamber_containers') return reply([...db.containers].reverse())
    if (name === 'chamber_container_batches') return reply(db.containers.map(c => ({ container_id: c.id })))
    return reply([])
  })
  return db
}

test('operator picks Komora, enters 7 batches, fills LEWA and PRAWA, an exchange goes to both', async ({ page }) => {
  const db = await mockDb(page)
  await page.goto('/tests/chambers.html')
  await page.getByRole('button', { name: /Automat 3/ }).click()
  await page.getByRole('button', { name: /Komora IS PRO/ }).click()
  await page.screenshot({ path: 'test-results/chambers-start.png', fullPage: true })
  await page.getByRole('button', { name: /Rozpocznij: Komora IS PRO/ }).click()
  await expect(page.getByText(/Przed nowym pojemnikiem wpisz serie/)).toBeVisible()
  for (const k of KEYS) {
    const row = page.getByRole('group', { name: k, exact: true })
    await row.getByRole('button', { name: 'Wpisz serię' }).click()
    await row.getByLabel(`Seria: ${k}`).fill(`2612-${KEYS.indexOf(k)}1`)
    await row.getByLabel(`Seria: ${k}`).press('Enter')
    await expect(row.getByText(`2612-${KEYS.indexOf(k)}1`)).toBeVisible()
  }
  await page.getByRole('button', { name: 'Nowa para — 04101 i 04102 i drukuj' }).click()
  const left = page.getByRole('group', { name: 'Pojemnik LEWA' }), right = page.getByRole('group', { name: 'Pojemnik PRAWA' })
  await expect(left.getByText('04101')).toBeVisible()
  await expect(right.getByText('04102')).toBeVisible()
  await page.getByRole('button', { name: 'Tak', exact: true }).click()
  const needle = page.getByRole('group', { name: 'Igła', exact: true })
  await needle.getByRole('button', { name: 'Wymiana' }).click()
  await needle.getByLabel('Seria: Igła').fill('2612-99')
  await needle.getByRole('button', { name: 'Zapisz wymianę' }).click()
  await expect(page.getByRole('status')).toContainText('dopisano do otwartych pojemników')
  await page.screenshot({ path: 'test-results/chambers-operator.png', fullPage: true })
  await page.getByRole('button', { name: /Zamknij oba i zacznij nową parę — 04103 i 04104/ }).click()
  await expect(left.getByText('04103')).toBeVisible()
  expect(db.containers.slice(0, 2).map(c => c.quantity)).toEqual([500, 500])
  await left.getByLabel('Sztuk w pojemniku').fill('320')
  await left.getByRole('button', { name: 'Zamknij LEWA' }).click()
  await expect(page.getByRole('button', { name: /Nowy pojemnik LEWA — 04105/ })).toBeVisible()
  expect(db.containers[2].quantity).toBe(320)
  expect(db.containers[3].closed_at).toBeNull()
})

test('with chambers disabled the start screen has no product choice', async ({ page }) => {
  await mockDb(page, false)
  await page.goto('/tests/chambers.html')
  await page.getByRole('button', { name: /Automat 3/ }).click()
  await expect(page.getByText('Co produkujesz?')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Rozpocznij zmianę/ })).toBeEnabled()
})

test('manager sees what was in a container and saves settings', async ({ page }) => {
  const db = await mockDb(page)
  const at = new Date().toISOString()
  db.containers.push({ id: 'c1', side: 'LEWA', series_number: '04101', shift_type: 'I', created_at: at, closed_at: at, quantity: 500, reprint_count: 0, operator: { full_name: 'Jan Kowalski' }, machine: { name: 'Automat 3', code: 'A3' },
    batches: [{ component_key: 'igla', batch_number: 'IG-1', from_start: true, added_at: at }, { component_key: 'igla', batch_number: 'IG-2', from_start: false, added_at: at }] })
  await page.goto('/tests/chambers.html?manager')
  await page.getByLabel('Szukaj pojemnika').fill('04101')
  await page.getByRole('button', { name: 'Szukaj' }).click()
  await expect(page.getByText('IG-1')).toBeVisible()
  await expect(page.getByText(/wymiana/)).toBeVisible()
  await page.screenshot({ path: 'test-results/chambers-manager.png', fullPage: true })
  const row = page.getByRole('group', { name: 'Automat 3' })
  await expect(row.getByLabel('Dzień produkcyjny (XXX)')).toHaveValue('41')
  await row.getByLabel('Sztuk w pojemniku').fill('600')
  await row.getByRole('button', { name: 'Zapisz' }).click()
  await expect(row.getByText('Zapisano.')).toBeVisible()
  expect(db.calls.find(c => c.name === 'chamber_settings_set')).toMatchObject({ p_machine: 'a3', p_enabled: true, p_day: 41, p_pieces: 600, p_prefix: null })
})
