import { test, expect, type Page } from '@playwright/test'

type Job = Record<string, unknown> & { id: string; order_number: string; machine_id: string; status: string; started_at: string }

// Atrapa bazy: zlecenia, półfabrykaty i funkcja production_job_create (z przezbrojeniem).
async function mockDb(page: Page) {
  const jobs: Job[] = []
  const components: Record<string, unknown>[] = []
  let clock = Date.parse('2026-12-03T08:00:00Z')
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(req.url())
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const reply = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    const path = url.pathname
    if (path.endsWith('/rpc/production_job_create')) {
      const b = req.postDataJSON()
      const running = jobs.find(j => j.machine_id === b.p_machine && j.status === 'active')
      if (running && !b.p_close_previous) return route.fulfill({ status: 400, headers, body: JSON.stringify({ message: `Na automacie trwa zlecenie ${running.order_number}.` }) })
      if (running) running.status = 'confirmed'
      clock += 60_000
      const job: Job = { id: `job-${jobs.length + 1}`, order_number: b.p_order, assortment_name: b.p_assortment, label_count: b.p_labels, multiplier: 650,
        calculated_qty: b.p_labels * 650, machine_id: b.p_machine, status: 'active', started_at: new Date(clock).toISOString(), series_number: null }
      jobs.push(job)
      ;['Igła biorcza', 'Stacja 1 — lewa'].forEach((label, i) => components.push({ id: `${job.id}-c${i}`, job_id: job.id, component_key: `k${i}`, component_label: label, is_dren: i === 1, batch_number: null, sort_order: i + 1, status: 'oczekuje' }))
      return route.fulfill({ headers, body: JSON.stringify(job) })
    }
    if (path.endsWith('/machines')) return reply([{ id: 'a3', name: 'Automat 3', code: 'A3', jobs_by_manager: false }, { id: 'a4', name: 'Automat 4', code: 'A4', jobs_by_manager: true }])
    if (path.endsWith('/production_jobs')) {
      const m = url.searchParams.get('machine_id')?.replace('eq.', '')
      const limit = Number(url.searchParams.get('limit') ?? Infinity)
      return reply(jobs.filter(j => !m || j.machine_id === m).sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, limit))
    }
    if (path.endsWith('/production_job_components')) {
      const id = url.searchParams.get('job_id')?.replace('eq.', '')
      return reply(components.filter(c => c.job_id === id))
    }
    return reply([])
  })
  return { jobs }
}

test('Automat 4: operator cannot start an order, manager adds it, operator sees it and enters batches only', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T08:00:00Z') })
  const db = await mockDb(page)
  await page.goto('/tests/jobs-by-manager.html')
  const operator = page.getByRole('region', { name: 'operator' })
  const manager = page.getByRole('region', { name: 'kierownik' })

  await expect(operator.getByText('Zlecenia na tym automacie dodaje kierownik')).toBeVisible()
  await expect(operator.getByRole('button', { name: /Rozpocznij nowe zlecenie/ })).toHaveCount(0)
  await expect(operator.getByText('Numer zlecenia')).toHaveCount(0)

  await manager.getByRole('button', { name: 'Nowe zlecenie na automat' }).click()
  await expect(manager.getByLabel('Automat')).toHaveValue('a4')   // domyślnie automat „od kierownika”
  await manager.getByLabel('Numer zlecenia').fill('04/12/26')
  await manager.getByLabel('Asortyment').selectOption('IS PRO SAFETY 180 cm')
  await manager.getByLabel('Liczba etykiet').fill('159')
  await expect(manager.getByText('103 350')).toBeVisible()
  await manager.getByRole('button', { name: 'Dodaj zlecenie' }).click()
  await expect(manager.getByText(/Zlecenie Z\/04\/12\/26 dodane na Automat 4/)).toBeVisible()
  expect(db.jobs[0]).toMatchObject({ order_number: 'Z/04/12/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 159 })

  // ekran operatora sam odświeża się co 20 s
  await page.clock.runFor(21_000)
  await expect(operator.getByText('Z/04/12/26')).toBeVisible()
  await expect(operator.getByText('Igła biorcza')).toBeVisible()
  await expect(operator.getByText('Zlecenia na tym automacie dodaje kierownik')).toHaveCount(0)
  await expect(operator.getByRole('button', { name: 'Popraw numer' })).toHaveCount(0)

  // przezbrojenie: nowe zlecenie wymaga zaznaczenia zakończenia trwającego
  await manager.getByRole('button', { name: 'Nowe zlecenie na automat' }).click()
  await manager.getByLabel('Numer zlecenia').fill('Z/05/12/26')
  await manager.getByLabel('Asortyment').selectOption('IS PRO 150 cm')
  await manager.getByLabel('Liczba etykiet').fill('100')
  await manager.getByRole('button', { name: 'Zakończ poprzednie i dodaj zlecenie' }).click()
  await expect(manager.getByRole('alert')).toContainText('trwa zlecenie Z/04/12/26')
  await manager.getByText(/Zakończ je \(zatwierdź\)/).click()
  await manager.getByRole('button', { name: 'Zakończ poprzednie i dodaj zlecenie' }).click()
  await expect(manager.getByText(/zakończono Z\/04\/12\/26/)).toBeVisible()
  expect(db.jobs.map(j => [j.order_number, j.status])).toEqual([['Z/04/12/26', 'confirmed'], ['Z/05/12/26', 'active']])
  // operator po chwili widzi nowe zlecenie zamiast zakończonego
  await page.clock.runFor(21_000)
  await expect(operator.getByText('Z/05/12/26')).toBeVisible()
  await expect(operator.getByText('Z/04/12/26')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/jobs-by-manager/flow.png', fullPage: true })
})

test('operator sees how many labels and pieces are left; the count goes down with every container', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T08:00:00Z') })
  const db = await mockDb(page)
  db.jobs.push({ id: 'job-1', order_number: 'Z/04/12/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 3, multiplier: 650,
    calculated_qty: 1950, machine_id: 'a4', status: 'active', started_at: '2026-12-03T07:00:00Z', series_number: null, shift_type: 'I' })
  const containers: Record<string, unknown>[] = []
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
  await page.route('http://127.0.0.1:4198/**', async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const path = new URL(req.url()).pathname
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const body = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    if (path.endsWith('/app_feature_flags') || path.endsWith('/machine_label_settings')) return body([{ enabled: true }])
    if (path.endsWith('/rpc/production_label_status')) {
      return route.fulfill({ headers, body: JSON.stringify([{ enabled: true, series_prefix: null, current_day: 410, day_containers: containers.length,
        next_series: `410${String(containers.length + 1).padStart(2, '0')}`, last_series: null }]) })
    }
    if (path.endsWith('/rpc/production_job_start_container')) {
      const c = { id: `c${containers.length + 1}`, job_id: 'job-1', label_no: containers.length + 1, production_day: 410, container_no: containers.length + 1,
        series_number: `410${String(containers.length + 1).padStart(2, '0')}`, batches: [], created_at: new Date().toISOString(), reprint_count: 0 }
      containers.push(c)
      return route.fulfill({ headers, body: JSON.stringify(c) })
    }
    if (path.endsWith('/production_job_containers')) return body(containers)
    return route.fallback()
  })
  await page.goto('/tests/jobs-by-manager.html')
  const operator = page.getByRole('region', { name: 'operator' })
  const left = operator.getByLabel('Do końca zlecenia')
  await expect(left).toContainText('3etykiet (pojemników) z 3')
  await expect(left).toContainText('1950szt. z 1950')

  await operator.getByRole('button', { name: /Nowy pojemnik/ }).click()
  await expect(left).toContainText('2etykiet (pojemników) z 3')
  await expect(left).toContainText('1300szt.')
  await expect(left).toContainText('Wykonano 1 etyk. · 650 szt. (33%)')
  await page.clock.runFor(31_000)
  await operator.getByRole('button', { name: /Nowy pojemnik/ }).click()
  await expect(left).toContainText('650szt.')
  await expect(operator.getByRole('button', { name: /Nowy dzień produkcyjny/ })).toHaveCount(0)
  await operator.getByLabel('Do końca zlecenia').screenshot({ path: 'test-results/jobs-by-manager/remaining.png' })
})

test('after a new container the operator confirms the print; labels from another shift cannot be reprinted by the operator', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T08:00:00Z') })
  const db = await mockDb(page)
  db.jobs.push({ id: 'job-1', order_number: 'Z/45/11/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 30, multiplier: 650,
    calculated_qty: 19500, machine_id: 'a4', status: 'active', started_at: '2026-12-02T07:00:00Z', series_number: null, shift_type: 'III' })
  // pojemnik z wczorajszej zmiany
  const containers: Record<string, unknown>[] = [{ id: 'c1', job_id: 'job-1', label_no: 1, production_day: 410, container_no: 22, series_number: '41022',
    batches: [], created_at: '2026-12-02T20:00:00Z', reprint_count: 0 }]
  const calls: string[] = []
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
  await page.route('http://127.0.0.1:4198/**', async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const path = new URL(req.url()).pathname
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const body = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    if (path.endsWith('/app_feature_flags') || path.endsWith('/machine_label_settings')) return body([{ enabled: true }])
    if (path.endsWith('/rpc/production_label_status')) {
      return route.fulfill({ headers, body: JSON.stringify([{ enabled: true, series_prefix: null, current_day: 411, day_containers: containers.length - 1,
        next_series: `411${String(containers.length).padStart(2, '0')}`, last_series: '41022' }]) })
    }
    if (path.endsWith('/rpc/production_job_start_container')) {
      const c = { id: `c${containers.length + 1}`, job_id: 'job-1', label_no: containers.length + 1, production_day: 411, container_no: containers.length,
        series_number: `411${String(containers.length).padStart(2, '0')}`, batches: [], created_at: new Date().toISOString(), reprint_count: 0 }
      containers.push(c)
      return route.fulfill({ headers, body: JSON.stringify(c) })
    }
    if (path.endsWith('/rpc/production_job_container_reprinted')) { calls.push(req.postDataJSON().p_container); return route.fulfill({ headers, body: '{}' }) }
    if (path.endsWith('/production_job_containers')) return body(containers)
    return route.fallback()
  })
  await page.goto('/tests/jobs-by-manager.html')
  const operator = page.getByRole('region', { name: 'operator' })
  await expect(operator.getByText('inna zmiana')).toBeHidden()   // lista wydrukowanych etykiet domyślnie zwinięta
  const text = (await operator.innerText()).toUpperCase()
  expect(text.indexOf('POJEMNIKI')).toBeLessThan(text.indexOf('DANE ZLECENIA'))   // etykiety nad danymi zlecenia
  await operator.screenshot({ path: 'test-results/jobs-by-manager/operator-layout.png' })
  await operator.getByText(/Wydrukowane etykiety \(1\)/).click()
  await expect(operator.getByText('41022', { exact: true }).last()).toBeVisible()
  await expect(operator.getByText('inna zmiana')).toBeVisible()
  await expect(operator.getByRole('button', { name: 'Drukuj ponownie' })).toHaveCount(0)

  await operator.getByRole('button', { name: /Nowy pojemnik — seria 41101/ }).click()
  const confirm = operator.getByLabel('Potwierdzenie wydruku')
  await expect(confirm).toContainText('Czy etykieta 41101 wydrukowała się poprawnie?')
  await confirm.getByRole('button', { name: 'Nie — drukuj jeszcze raz' }).click()
  await expect(operator.getByText('Etykieta 41101 wysłana ponownie do drukarki.')).toBeVisible()
  expect(calls).toEqual(['c2'])
  await confirm.getByRole('button', { name: 'Tak' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(operator.getByRole('button', { name: 'Drukuj ponownie' })).toHaveCount(1)   // tylko etykieta z tej zmiany
})

test('manager sees the print history of an order and reprints a label from any shift as a copy', async ({ page }) => {
  const containers: Record<string, unknown>[] = [
    { id: 'c1', job_id: 'job-1', label_no: 1, production_day: 410, container_no: 22, series_number: '41022', batches: [],
      created_at: '2026-12-02T20:00:00Z', reprint_count: 1, operator: { full_name: 'Fabian Szlendak' }, shift: { shift_type: 'III' } },
    { id: 'c2', job_id: 'job-1', label_no: 2, production_day: 411, container_no: 1, series_number: '41101', batches: [],
      created_at: '2026-12-03T06:10:00Z', reprint_count: 0, operator: { full_name: 'Jan Kowalski' }, shift: { shift_type: 'I' } }]
  const reprints = [{ record_id: 'c1', created_at: '2026-12-02T21:00:00Z', user: { full_name: 'Fabian Szlendak' } }]
  const calls: string[] = []
  const logQueries: string[] = []
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
  await page.route('http://127.0.0.1:4198/**', async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(req.url())
    if (url.pathname.endsWith('/rpc/production_job_container_reprinted')) {
      const id = req.postDataJSON().p_container
      calls.push(id)
      const c = containers.find(x => x.id === id)!
      c.reprint_count = (c.reprint_count as number) + 1
      reprints.push({ record_id: id, created_at: '2026-12-03T09:00:00Z', user: { full_name: 'Anna Kierownik' } })
      return route.fulfill({ headers, body: '{}' })
    }
    if (url.pathname.endsWith('/production_job_containers')) return route.fulfill({ headers, body: JSON.stringify(containers) })
    if (url.pathname.endsWith('/audit_logs')) { logQueries.push(url.search); return route.fulfill({ headers, body: JSON.stringify(reprints) }) }
    return route.fulfill({ headers, body: '[]' })
  })
  await page.addInitScript(() => { window.print = () => {} })
  page.on('dialog', d => void d.accept())
  await page.goto('/tests/jobs-by-manager.html?history')
  const history = page.getByLabel('Historia wydruku etykiet')
  await expect(history).toContainText('2 / 3 etykiet')
  await expect(history).toContainText('zm. III · Fabian Szlendak')
  await expect(history).toContainText('Kopie: 1')
  await expect(history).toContainText('KOPIA 1: 02.12.2026, 22:00 · Fabian Szlendak')
  expect(decodeURIComponent(logQueries[0])).toContain('new_values->>event=eq.label_reprint')
  expect(decodeURIComponent(logQueries[0])).toContain('new_values->>job_id=eq.job-1')
  // etykieta z wczorajszej zmiany III - kierownik może ją wydrukować ponownie
  await expect(history.getByRole('button', { name: 'Drukuj ponownie' })).toHaveCount(2)
  await history.getByRole('button', { name: 'Drukuj ponownie' }).last().click()
  await expect(history).toContainText('Etykieta 41022 wysłana do drukarki jako KOPIA.')
  expect(calls).toEqual(['c1'])
  await expect(history).toContainText('KOPIA 2: 03.12.2026, 10:00 · Anna Kierownik')
  await history.screenshot({ path: 'test-results/jobs-by-manager/print-history.png' })
})

test('manager sees order progress and plans a queue; the operator starts the next queued order after confirming', async ({ page }) => {
  const db = await mockDb(page)
  db.jobs.push({ id: 'job-1', order_number: 'Z/04/12/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 10, multiplier: 650,
    calculated_qty: 6500, machine_id: 'a4', status: 'active', started_at: '2026-12-03T07:00:00Z', series_number: null, shift_type: 'I' })
  const queue: Record<string, unknown>[] = []
  const containers = Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, job_id: 'job-1' }))
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
  await page.route('http://127.0.0.1:4198/**', async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(req.url())
    const path = url.pathname
    const json = (v: unknown) => route.fulfill({ headers, body: JSON.stringify(v) })
    const sorted = () => queue.sort((a, b) => (a.position as number) - (b.position as number))
    if (path.endsWith('/machine_label_settings')) return json([{ machine_id: 'a4', enabled: true }])
    if (path.endsWith('/production_job_containers')) return json(url.searchParams.get('job_id')?.includes('job-1') ? containers : [])
    if (path.endsWith('/production_job_queue')) {
      const m = url.searchParams.get('machine_id')?.replace('eq.', '')
      return json(sorted().filter(q => !m || q.machine_id === m).slice(0, Number(url.searchParams.get('limit') ?? Infinity)))
    }
    if (path.endsWith('/rpc/production_job_queue_add')) {
      const b = req.postDataJSON()
      const item = { id: `q${queue.length + 1}`, machine_id: b.p_machine, order_number: b.p_order, assortment_name: b.p_assortment, label_count: b.p_labels,
        position: queue.length + 1, created_by: null, created_at: '2026-12-03T08:00:00Z' }
      queue.push(item)
      return json(item)
    }
    if (path.endsWith('/rpc/production_job_queue_move')) {
      const b = req.postDataJSON()
      const list = sorted()
      const i = list.findIndex(q => q.id === b.p_id)
      const n = list[i + b.p_dir]
      if (n) { const p = list[i].position; list[i].position = n.position; n.position = p }
      return json(null)
    }
    if (path.endsWith('/rpc/production_job_queue_start')) {
      const b = req.postDataJSON()
      const item = queue.find(q => q.id === b.p_id)!
      queue.splice(queue.indexOf(item), 1)
      const job = { id: `job-${db.jobs.length + 1}`, order_number: item.order_number as string, assortment_name: item.assortment_name, label_count: item.label_count,
        multiplier: 700, calculated_qty: (item.label_count as number) * 700, machine_id: 'a4', status: 'active', started_at: '2026-12-03T09:00:00Z', series_number: null }
      db.jobs.push(job)
      return json(job)
    }
    return route.fallback()
  })
  await page.goto('/tests/jobs-by-manager.html?queue')
  const manager = page.getByRole('region', { name: 'kierownik' })
  const operator = page.getByRole('region', { name: 'operator' })
  const a4 = manager.getByLabel('Automat Automat 4')

  // pasek realizacji: 4 z 10 etykiet
  await expect(a4.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
  await expect(a4).toContainText('Zostało 6 etykiet · 3900 szt.')
  await expect(a4).toContainText('Kolejka (0)')

  for (const [order, labels] of [['05/12/26', '100'], ['06/12/26', '50']]) {
    await manager.getByRole('button', { name: 'Nowe zlecenie na automat' }).click()
    await expect(manager.getByRole('combobox', { name: /^Automat/ })).toHaveValue('a4')
    await manager.getByLabel('Numer zlecenia').fill(order)
    await manager.getByLabel('Asortyment').selectOption('IS PRO 150 cm')
    await manager.getByLabel('Liczba etykiet').fill(labels)
    await manager.getByRole('button', { name: 'Dodaj do kolejki (po Z/04/12/26)' }).click()
    await expect(manager.getByText(`Zlecenie Z/${order} dodane do kolejki Automat 4.`)).toBeVisible()
  }
  await expect(a4).toContainText('Kolejka (2)')
  await expect(a4.getByLabel('Kolejka Z/05/12/26')).toContainText('IS PRO 150 cm · 100 et. · 70 000 szt.')
  await a4.getByLabel('Kolejka Z/06/12/26').getByRole('button', { name: 'W górę' }).click()
  await expect(a4.getByLabel(/^Kolejka Z\//).first()).toContainText('Z/06/12/26')
  await manager.screenshot({ path: 'test-results/jobs-by-manager/queue.png' })

  // operator zatwierdza bieżące (tu: w atrapie) i rozpoczyna pierwsze z kolejki
  db.jobs[0].status = 'confirmed'
  await page.reload()
  const next = operator.getByLabel('Następne zlecenie z kolejki')
  await expect(next).toContainText('Z/06/12/26')
  await next.getByRole('button', { name: 'Rozpocznij zlecenie Z/06/12/26' }).click()
  await expect(operator.getByText('Z/06/12/26').first()).toBeVisible()
  await expect(next).toHaveCount(0)
  await expect(manager.getByLabel('Automat Automat 4')).toContainText('Kolejka (1)', { timeout: 35_000 })
})

test('order window: progress and labels on top, order data below, batch change history collapsed', async ({ page }) => {
  const job = { id: 'job-1', order_number: 'Z/04/12/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 10, multiplier: 650, calculated_qty: 6500,
    machine_id: 'a4', machine: { name: 'Automat 4', code: 'A4' }, operator: { full_name: 'Jan Kowalski' }, status: 'active',
    started_at: '2026-12-03T07:00:00Z', series_number: null, shift_type: 'I', updated_at: '2026-12-03T07:00:00Z' }
  const containers = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, job_id: 'job-1', label_no: i + 1, series_number: `4110${i + 1}`, batches: [],
    created_at: '2026-12-03T08:00:00Z', reprint_count: 0 }))
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
  await page.route('http://127.0.0.1:4198/**', async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const path = new URL(req.url()).pathname
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const json = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    if (path.endsWith('/app_feature_flags')) return json([{ enabled: true }])
    if (path.endsWith('/machine_label_settings')) return json([{ machine_id: 'a4', enabled: true, current_day: 411 }])
    if (path.endsWith('/machines')) return json([{ id: 'a4', name: 'Automat 4', code: 'A4', jobs_by_manager: true }])
    if (path.endsWith('/production_jobs')) return json([job])
    if (path.endsWith('/production_job_containers')) return json(containers)
    if (path.endsWith('/production_job_components')) return json([{ id: 'k1', job_id: 'job-1', component_key: 'igla', component_label: 'Igła biorcza', is_dren: false, batch_number: 'B-200', sort_order: 1 }])
    if (path.endsWith('/production_job_component_history')) return json([{ id: 'h1', job_id: 'job-1', component_id: 'k1', previous_batch_number: 'B-100', new_batch_number: 'B-200',
      changed_at: '2026-12-03T09:00:00Z', changed_by_profile: { full_name: 'Jan Kowalski' } }])
    return json([])
  })
  await page.goto('/tests/jobs-by-manager.html?page')
  await expect(page.getByLabel('Automat Automat 4').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70')
  // pasek w tabeli przy trwającym zleceniu
  await expect(page.locator('tbody').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70')
  await page.locator('tbody').getByText('Z/04/12/26').click()
  const modal = page.locator('.fixed.inset-0')
  await expect(modal.getByLabel('Historia wydruku etykiet')).toBeVisible()
  await expect(modal.getByLabel('Realizacja zlecenia w oknie')).toContainText('Zostało 3 etykiet · 1950 szt.')
  const text = await modal.innerText()
  const order = ['Wykonano', 'ETYKIETY', 'Historia wydruku etykiet', 'DANE ZLECENIA', 'Półfabrykaty użyte', 'Historia wymian półfabrykatów (1)']
  const positions = order.map(t => text.indexOf(t))
  expect(positions.every(p => p >= 0)).toBe(true)
  expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  await expect(modal.getByText('B-100', { exact: true })).toBeHidden()
  await modal.getByText('Historia wymian półfabrykatów (1)').click()
  await expect(modal.getByText('B-100', { exact: true })).toBeVisible()
  await modal.locator('> div').screenshot({ path: 'test-results/jobs-by-manager/order-window.png' })
})

test('production traceability: a series shows its components, an order its series ranges, a component batch the products it went into', async ({ page }) => {
  const job = { id: 'job-1', order_number: 'Z/45/11/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 30, multiplier: 650, calculated_qty: 19500,
    status: 'confirmed', started_at: '2026-12-03T05:00:00Z', confirmed_at: '2026-12-04T12:00:00Z', shift_type: 'I',
    machine: { name: 'Automat 4', code: 'A4' }, operator: { full_name: 'Jan Kowalski' } }
  const snap = (igla: string) => [{ component_label: 'Igła biorcza', is_dren: false, batch_number: igla, sort_order: 1 },
    { component_label: 'Stacja 1 — lewa', is_dren: true, batch_number: 'D-7', sort_order: 2 }]
  const containers = [
    ...Array.from({ length: 3 }, (_, i) => ({ id: `a${i}`, job_id: 'job-1', label_no: i + 1, production_day: 411, container_no: i + 1, series_number: `4110${i + 1}`,
      created_at: `2026-12-03T0${6 + i}:00:00Z`, batches: snap('I-1'), reprint_count: 0, operator: { full_name: 'Jan Kowalski' }, shift: { shift_type: 'I' } })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `b${i}`, job_id: 'job-1', label_no: i + 4, production_day: 412, container_no: i + 1, series_number: `4120${i + 1}`,
      created_at: `2026-12-04T0${6 + i}:00:00Z`, batches: snap('I-2'), reprint_count: i, operator: { full_name: 'Anna Nowak' }, shift: { shift_type: 'I' } }))]
  const components = [{ id: 'k1', component_label: 'Igła biorcza', is_dren: false, batch_number: 'I-2', sort_order: 1 },
    { id: 'k2', component_label: 'Stacja 1 — lewa', is_dren: true, batch_number: 'D-7', sort_order: 2 }]
  // wymiana igły I-1 → I-2 w trakcie pojemnika 41103
  const history = [{ component_id: 'k1', previous_batch_number: 'I-1', new_batch_number: 'I-2', changed_at: '2026-12-03T08:30:00Z', changed_by_profile: { full_name: 'Jan Kowalski' } }]
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
  await page.route('http://127.0.0.1:4198/**', async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(req.url())
    const path = url.pathname
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const json = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    const p = Object.fromEntries(url.searchParams)
    if (path.endsWith('/production_job_containers')) {
      if (p.or) { const bare = /series_number\.eq\.(\w+)/.exec(p.or)![1]; return json(containers.filter(c => c.series_number === bare)) }
      return json(containers)
    }
    if (path.endsWith('/production_jobs')) return json(p.order_number && p.order_number !== 'eq.Z/45/11/26' ? [] : [job])
    if (path.endsWith('/production_job_components')) return json(p.batch_number ? (p.batch_number.toLowerCase() === 'ilike.i-2' ? [{ job_id: 'job-1' }] : []) : components)
    if (path.endsWith('/production_job_component_history')) return json(p.or ? (p.or.includes("\"I-2\"") ? [{ job_id: 'job-1' }] : []) : history)
    return json([])
  })
  await page.goto('/tests/jobs-by-manager.html?trace')
  const box = page.getByLabel('Szukaj w produkcji')

  // 1. seria wyrobu z kodu QR etykiety → z czego powstał
  await box.fill('ZLEC:Z/45/11/26;SERIA:B-41103;Igla:I-1')
  await page.getByRole('button', { name: 'Szukaj' }).click()
  const hit = page.getByLabel('Wynik wyszukiwania')
  await expect(hit).toContainText('Z/45/11/26')
  const c3 = hit.getByLabel('Pojemnik 41103')
  await expect(c3).toContainText('Igła biorcza')
  await expect(c3).toContainText('I-1 → I-2 · Jan Kowalski')   // wymiana w trakcie pojemnika
  await expect(c3).toContainText('D-7')
  await page.screenshot({ path: 'test-results/jobs-by-manager/trace-series.png', fullPage: true })

  // 2. zlecenie → zakresy serii
  await box.fill('45/11/26')
  await page.getByRole('button', { name: 'Szukaj' }).click()
  await expect(page.getByLabel('Wynik wyszukiwania')).toContainText('41101-41103, 41201-41202')
  await expect(page.getByLabel('Wynik wyszukiwania')).toContainText('Serie wyrobu (5 / 30 etykiet)')

  // 3. seria półfabrykatu → do których wyrobów weszła
  await box.fill('I-2')
  await page.getByRole('button', { name: 'Szukaj' }).click()
  await expect(page.getByLabel('Wynik wyszukiwania')).toContainText('Wyroby (pojemniki) z tą serią — 3')
  await expect(page.getByLabel('Wynik wyszukiwania')).toContainText('41103, 41201-41202')
  await page.screenshot({ path: 'test-results/jobs-by-manager/trace-batch.png', fullPage: true })

  await box.fill('X-999')
  await page.getByRole('button', { name: 'Szukaj' }).click()
  await expect(page.getByText('nie występuje w żadnym zleceniu')).toBeVisible()
})
