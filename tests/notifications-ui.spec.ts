import { test, expect, type Page } from '@playwright/test'

type Row = { id: string; user_id: string; type: string; title: string; body: string; is_read: boolean; created_at: string }
const USER = '00000000-0000-0000-0000-000000000001'

async function mockNotifications(page: Page, now: () => number) {
  const rows: Row[] = []
  const patches: string[] = []
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(request.url())
    if (!url.pathname.endsWith('/notifications')) return route.fulfill({ headers, body: '[]' })
    const p = url.searchParams
    if (request.method() === 'PATCH') {
      patches.push(url.search)
      const ids = p.get('id')?.match(/in\.\((.*)\)/)?.[1].split(',').map(s => s.replace(/"/g, '')) ?? null
      const lt = p.get('created_at')?.replace(/^lt\./, '')
      for (const r of rows) {
        if (ids && ids.includes(r.id)) r.is_read = true
        if (!ids && lt && r.created_at < lt && !r.is_read) r.is_read = true
      }
      return route.fulfill({ headers, body: '' })
    }
    const gte = p.get('created_at')?.replace(/^gte\./, '') ?? ''
    return route.fulfill({ headers, body: JSON.stringify(rows.filter(r => !r.is_read && r.created_at >= gte)) })
  })
  const add = (id: string, ageMs: number, title = `Zmiana ${id}`) =>
    rows.push({ id, user_id: USER, type: 'production_job_update', title, body: 'Nowy numer serii: 1. Sprawdź i wpisz do raportu.', is_read: false, created_at: new Date(now() - ageMs).toISOString() })
  return { rows, patches, add }
}

test('old backlog is not shown, new changes appear live while working and hide by themselves', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T10:00:00Z') })
  const api = await mockNotifications(page, () => new Date('2026-12-03T10:00:00Z').getTime())
  api.add('stara-z-listopada', 30 * 24 * 3600_000, 'Damian zmienił(a): Stacja 2 — prawa (Z/40/11/26)')
  await page.goto('/tests/notifications.html')
  await page.clock.runFor(2000)
  await expect(page.getByText('Z/40/11/26')).toHaveCount(0)
  await expect.poll(() => api.rows[0].is_read).toBe(true)   // zaległość oznaczona jako odczytana

  // operator wpisuje wynik - na tej samej stronie pojawia się nowa zmiana serii (bez przełączania zakładek)
  await page.getByLabel('licznik').fill('4256')
  api.add('nowa', 0, 'Iwona zmieniła: Komora kroplowa')
  await page.clock.runFor(11_000)
  await expect(page.getByText('Iwona zmieniła: Komora kroplowa')).toBeVisible()
  await expect(page.getByLabel('licznik')).toHaveValue('4256')

  await page.clock.runFor(31_000)
  await expect(page.getByText('Iwona zmieniła: Komora kroplowa')).toHaveCount(0)
  await expect.poll(() => api.rows.find(r => r.id === 'nowa')!.is_read).toBe(true)
  // i nie wraca przy kolejnym sprawdzeniu
  await page.clock.runFor(11_000)
  await expect(page.getByText('Iwona zmieniła: Komora kroplowa')).toHaveCount(0)
})

test('at most 3 at once, "Wpisano" hides one and the next from the queue shows up', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T10:00:00Z') })
  const api = await mockNotifications(page, () => new Date('2026-12-03T10:00:00Z').getTime())
  for (const id of ['a', 'b', 'c', 'd', 'e']) api.add(id, 60_000)
  await page.goto('/tests/notifications.html')
  await page.clock.runFor(2000)
  await expect(page.getByRole('button', { name: 'Wpisano' })).toHaveCount(3)
  await expect(page.getByText('+2 kolejne')).toBeVisible()
  await page.getByRole('button', { name: 'Wpisano' }).first().click()
  await expect(page.getByText('Zmiana a')).toHaveCount(0)
  await expect(page.getByText('Zmiana d')).toBeVisible()
  await page.screenshot({ path: 'test-results/notifications/queue.png' })
})
