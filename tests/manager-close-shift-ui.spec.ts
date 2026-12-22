import { test, expect, type Page } from '@playwright/test'

const OPERATOR = '00000000-0000-0000-0000-000000000001'

// Atrapa bazy: jedna otwarta zmiana; PATCH respektuje warunek ended_at=is.null.
async function open(page: Page, closedMeanwhile = false) {
  const shift: Record<string, unknown> = {
    id: 's1', machine_id: 'a4', shift_type: 'I', shift_date: '2026-12-03', operator_1_id: OPERATOR, operator_2_id: null,
    started_at: '2026-12-03T05:00:00Z', ended_at: null, summary_notes: 'Stara notatka', operator_1: { full_name: 'Jan Kowalski' }
  }
  const patches: { query: URLSearchParams; body: Record<string, unknown> }[] = []
  await page.clock.install({ time: new Date('2026-12-03T08:00:00Z') })
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    const url = new URL(req.url())
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const reply = (rows: unknown[]) => route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    if (url.pathname.endsWith('/machines')) return reply([{ id: 'a4', name: 'Automat 4', code: 'A4', is_active: true, target_per_hour: 3200 }])
    if (url.pathname.endsWith('/profiles')) return reply([{ id: OPERATOR, full_name: 'Jan Kowalski' }])
    if (url.pathname.endsWith('/shifts')) {
      if (req.method() === 'PATCH') {
        patches.push({ query: url.searchParams, body: req.postDataJSON() })
        if (closedMeanwhile) return reply([])
        Object.assign(shift, req.postDataJSON())
        return reply([{ id: 's1' }])
      }
      return reply(url.searchParams.get('ended_at') === 'is.null' && shift.ended_at ? [] : [shift])
    }
    return reply([])
  })
  await page.goto('/tests/manager-close-shift.html')
  await page.getByRole('button', { name: 'Korekta zmiany' }).first().click()
  return patches
}

test('manager closes a mistakenly opened shift with a reason', async ({ page }) => {
  const patches = await open(page)
  await expect(page.getByText('Rozliczenie czasu zmiany')).toBeVisible()
  await page.getByRole('checkbox', { name: /Zakończ błędnie otwartą zmianę/ }).check()
  await expect(page.getByText('Rozliczenie czasu zmiany')).toHaveCount(0)
  const close = page.getByRole('button', { name: 'Zakończ zmianę', exact: true })
  const reason = page.getByLabel(/Powód zamknięcia/)
  await reason.fill('   za krótki   ')
  await expect(close).toBeDisabled()
  await reason.fill('Zmiana otwarta na złym automacie')
  await page.screenshot({ path: 'test-results/manager-close-shift.png' })
  await close.click()
  await expect(page.getByText('Brak aktywnych zmian')).toBeVisible()
  expect(patches).toHaveLength(1)
  expect(patches[0].query.get('id')).toBe('eq.s1')
  expect(patches[0].query.get('ended_at')).toBe('is.null')
  expect(patches[0].body).toMatchObject({ ended_early: true, early_end_reason: 'Zmiana otwarta na złym automacie' })
  expect(patches[0].body.ended_at).toBeTruthy()
  expect(patches[0].body.summary_notes).toBe('Stara notatka\n[ZAMKNIĘTA PRZEZ KIEROWNIKA] Powód: Zmiana otwarta na złym automacie')
})

test('a shift closed in the meantime is not overwritten', async ({ page }) => {
  await open(page, true)
  await page.getByRole('checkbox', { name: /Zakończ błędnie otwartą zmianę/ }).check()
  await page.getByLabel(/Powód zamknięcia/).fill('Zmiana otwarta na złym automacie')
  await page.getByRole('button', { name: 'Zakończ zmianę', exact: true }).click()
  await expect(page.getByText('Ta zmiana została już zamknięta. Odśwież panel.')).toBeVisible()
})

test('ordinary correction still saves without closing', async ({ page }) => {
  const patches = await open(page)
  await page.getByRole('button', { name: 'Zapisz korekte zmiany' }).click()
  await expect(page.getByRole('button', { name: 'Zapisz korekte zmiany' })).toHaveCount(0)
  expect(patches).toHaveLength(1)
  expect(patches[0].body).not.toHaveProperty('ended_at')
})
