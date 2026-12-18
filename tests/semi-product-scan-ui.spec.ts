import { test, expect, type Page } from '@playwright/test'

// Podstawiony backend: production_job_scan_apply zachowuje się jak funkcja z migracji 099 (uproszczenie: miejsca 1-20,
// automat A3), lista niepotwierdzonych skanów jest trzymana w pamięci.
function mockBackend(page: Page) {
  const batches = new Map<number, string>()
  const scans: Record<string, unknown>[] = []
  let n = 0
  return page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const name = new URL(req.url()).pathname.split('/').pop()!
    if (name === 'production_job_scans') {
      return route.fulfill({ headers, body: JSON.stringify(scans.filter(s => !s.acknowledged_at).slice().reverse()) })
    }
    if (name === 'production_job_scan_apply') {
      const b = req.postDataJSON()
      const base = { id: `s${++n}`, machine_id: 'm1', job_id: 'j1', slot: b.p_slot, slot_code: b.p_slot_code, batch_number: b.p_batch,
        previous_batch_number: null, source: b.p_source, scanned_at: new Date().toISOString(), acknowledged_at: null, message: null,
        component_id: b.p_slot ? `c${b.p_slot}` : null }
      let row: Record<string, unknown>
      if (b.p_error) row = { ...base, result: 'error', message: b.p_error }
      else if (b.p_slot == null) row = { ...base, result: 'error', component_id: null, message: 'Seria zeskanowana bez etykiety miejsca — nie zapisano.' }
      else {
        const prev = batches.get(b.p_slot)
        batches.set(b.p_slot, b.p_batch)
        row = { ...base, result: prev == null ? 'saved' : prev === b.p_batch ? 'unchanged' : 'exchanged', previous_batch_number: prev && prev !== b.p_batch ? prev : null }
      }
      scans.push(row)
      return route.fulfill({ headers, body: JSON.stringify(row) })
    }
    if (name === 'production_job_scans_acknowledge') {
      const ids: string[] = req.postDataJSON().p_ids
      scans.forEach(s => { if (ids.includes(s.id as string)) s.acknowledged_at = new Date().toISOString() })
      return route.fulfill({ headers, body: JSON.stringify(ids.length) })
    }
    return route.fulfill({ headers, body: '[]' })
  })
}

// Czytnik jako klawiatura: znaki co kilka ms i Enter.
const scanner = (page: Page, code: string) => page.keyboard.type(code + '\n', { delay: 5 })

test('scanner flow: slot then batch, exchange, errors, review list and acknowledgement', async ({ page }, testInfo) => {
  await mockBackend(page)
  await page.goto('/tests/semi-product-scan.html')
  const station = page.getByLabel('Skanowanie półfabrykatów')
  await expect(station).toContainText('Brak nowych skanów')

  // Fokus na przycisku: Enter ze skanera nie może go „kliknąć”, znaki nie mogą nic zmienić.
  let clicks = 0
  await page.exposeFunction('countClick', () => { clicks++ })
  await page.getByRole('button', { name: 'Przycisk z fokusem' }).evaluate(b => b.addEventListener('click', () => (window as unknown as { countClick: () => void }).countClick()))
  await page.getByRole('button', { name: 'Przycisk z fokusem' }).focus()

  await scanner(page, 'PY-A3-01')
  await expect(station).toContainText('Wybrane miejsce')
  await expect(station).toContainText('Osłonka igły biorczej')
  await scanner(page, '2412-055')
  await expect(station).toContainText('zapisano')
  await expect(page.getByTestId('saved')).toHaveText('zapisy: 1')
  expect(clicks).toBe(0)

  // Wymiana na drenie
  await scanner(page, 'PY-A3-15')
  await expect(station).toContainText('Dren · Stacja 2 — lewa')
  await scanner(page, 'DR-1')
  await scanner(page, 'PY-A3-15')
  await scanner(page, 'DR-2')
  await expect(station).toContainText('wymiana z DR-1')

  // Błędy: seria bez miejsca, etykieta innego automatu
  await scanner(page, 'LOT-777')
  await expect(station).toContainText('bez etykiety miejsca')
  await scanner(page, 'PY-A4-02')
  await expect(station).toContainText('automatu A4')

  // Ręczne pisanie w polu nie jest przechwytywane
  await page.getByLabel('Pole ręczne').pressSequentially('abc', { delay: 120 })
  await expect(page.getByLabel('Pole ręczne')).toHaveValue('abc')

  await expect(station).toContainText('Skany do sprawdzenia (5)')
  await expect(station).toContainText('błędy: 2')
  await expect(page.getByTestId('highlight')).toHaveText('c1,c15')
  await page.screenshot({ path: testInfo.outputPath('scan-station.png'), fullPage: true })

  await page.getByRole('button', { name: 'Sprawdziłem' }).click()
  await expect(station).toContainText('Skany do sprawdzenia (0)')
  await expect(page.getByTestId('highlight')).toHaveText('')
})

test('a failed request is kept on screen as not saved', async ({ page }) => {
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const name = new URL(route.request().url()).pathname.split('/').pop()!
    if (name === 'production_job_scan_apply') return route.fulfill({ status: 500, headers, body: JSON.stringify({ message: 'Brak sieci testowej' }) })
    return route.fulfill({ headers, body: '[]' })
  })
  await page.goto('/tests/semi-product-scan.html')
  const station = page.getByLabel('Skanowanie półfabrykatów')
  await scanner(page, 'PY-A3-02')
  await scanner(page, 'L-9')
  await expect(station).toContainText('nie dotarł do bazy')
  await expect(station).toContainText('Skany do sprawdzenia (1)')
})

test('job page: scanned slots by scanner, four slots typed by hand in an always-visible field', async ({ page }, testInfo) => {
  const keys = ['oslonka_igly_biorczej', 'zatyczka_odpowietrznika', 'igla_biorcza', 'komora_kroplowa', 'oslonka_lacznika_luer_lock',
    'lacznik_luer_lock', 'regulator_przeplywu', 'rolka_regulatora_przeplywu', 'tasma_zabezpieczajaca', 'filtr_powietrza', 'filtr_plynu', 'rozpuszczalnik']
  const labels = ['Osłonka igły biorczej', 'Zatyczka odpowietrznika', 'Igła biorcza', 'Komora kroplowa', 'Osłonka łącznika luer lock',
    'Łącznik luer lock', 'Regulator przepływu', 'Rolka regulatora przepływu', 'Taśma zabezpieczająca', 'Filtr powietrza', 'Filtr płynu', 'Rozpuszczalnik']
  const components = [
    ...keys.map((k, i) => ({ id: `c${i + 1}`, job_id: 'j1', component_key: k, component_label: labels[i], is_dren: false, batch_number: null, status: 'oczekuje', entered_at: null, sort_order: i + 1 })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `c${13 + i}`, job_id: 'j1', component_key: `dren_st${Math.floor(i / 2) + 1}_${i % 2 ? 'prawa' : 'lewa'}`, component_label: `Stacja ${Math.floor(i / 2) + 1} — ${i % 2 ? 'prawa' : 'lewa'}`, is_dren: true, batch_number: null, status: 'oczekuje', entered_at: null, sort_order: 13 + i }))
  ]
  const scans: Record<string, unknown>[] = []
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const name = new URL(req.url()).pathname.split('/').pop()!
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const reply = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? (rows[0] ?? null) : rows) })
    if (name === 'production_jobs' && req.method() === 'GET') return reply([{ id: 'j1', order_number: 'Z/7/12/26', series_number: null, assortment_name: 'IS PRO 150 cm', assortment_length_cm: 150, label_count: 10, multiplier: 700, calculated_qty: 7000, machine_id: 'm1', operator_id: 'op1', shift_type: 'I', started_at: new Date().toISOString(), status: 'active' }])
    if (name === 'production_job_components' && req.method() === 'GET') return reply(components)
    if (name === 'production_job_components' && req.method() === 'PATCH') {
      const id = new URL(req.url()).searchParams.get('id')!.replace('eq.', '')
      const c = components.find(x => x.id === id)!
      Object.assign(c, req.postDataJSON())
      return reply([c])
    }
    if (name === 'app_feature_flags' || name === 'machine_scan_settings') return reply([{ enabled: true }])
    if (name === 'production_job_scans') return reply(scans.filter(s => !s.acknowledged_at).slice().reverse())
    if (name === 'production_job_scan_apply') {
      const b = req.postDataJSON()
      const c = components.find(x => x.sort_order === b.p_slot)
      const row = c ? { id: `s${scans.length + 1}`, slot: b.p_slot, batch_number: b.p_batch, component_id: c.id, result: 'saved', source: b.p_source, scanned_at: new Date().toISOString(), acknowledged_at: null }
        : { id: `s${scans.length + 1}`, slot: null, batch_number: b.p_batch, component_id: null, result: 'error', message: 'Seria zeskanowana bez etykiety miejsca — nie zapisano.', source: b.p_source, scanned_at: new Date().toISOString(), acknowledged_at: null }
      if (c) Object.assign(c, { batch_number: b.p_batch, status: 'aktywny', entered_at: new Date().toISOString() })
      scans.push(row)
      return route.fulfill({ headers, body: JSON.stringify(row) })
    }
    return reply([])
  })
  await page.goto('/tests/semi-product-scan-page.html')
  const station = page.getByLabel('Skanowanie półfabrykatów')
  await expect(station).toBeVisible()

  // Cztery pozycje ręczne: pole od razu widoczne, bez klikania „wpisz ręcznie”.
  for (const label of ['Taśma zabezpieczająca', 'Filtr powietrza', 'Filtr płynu', 'Rozpuszczalnik']) {
    await expect(page.getByLabel(`Numer serii: ${label}`)).toBeVisible()
  }
  await expect(page.getByLabel('Numer serii: Igła biorcza')).toHaveCount(0)
  await expect(page.getByText('✍️ wpis ręczny')).toHaveCount(4)

  await page.getByLabel('Numer serii: Filtr płynu').fill('FP-2412')
  await page.getByLabel('Numer serii: Filtr płynu').press('Enter')
  await expect(page.getByText('✅ FP-2412')).toBeVisible()
  // Po ręcznym zapisie fokus nie zostaje w polu - następny skan czytnika idzie do panelu.
  await scanner(page, 'PY-A3-03')
  await scanner(page, 'IB-555')
  await expect(station).toContainText('IB-555')
  await expect(page.getByText('🔔 IB-555')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('job-page.png'), fullPage: true })
})
