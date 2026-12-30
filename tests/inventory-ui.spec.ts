import { test, expect, type Browser, type Page } from '@playwright/test'
import { inventoryDb } from './inventory-db.mjs'

// Ekran działa tu na prawdziwej migracji 102 (PGlite); atrapą jest tylko warstwa HTTP.
type Net = { offline: boolean; loseReply: boolean }
async function device(browser: Browser, db: any, person: string) {
  const net: Net = { offline: false, loseReply: false }
  const context = await browser.newContext({ viewport: { width: 800, height: 1200 } })
  const page = await context.newPage()
  page.on('dialog', d => void d.accept())
  await page.route('http://127.0.0.1:4198/**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, body: '' })
    if (net.offline) return route.abort()
    const url = new URL(req.url()), name = url.pathname.split('/').pop()!
    try {
      if (url.pathname.includes('/rpc/')) {
        const body = req.postDataJSON(), keys = Object.keys(body)
        const { rows } = await db.query(`SELECT to_jsonb(${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')})) AS r`, Object.values(body))
        if (net.loseReply && name === 'inventory_scan') { net.loseReply = false; return route.abort() }
        return route.fulfill({ headers, body: JSON.stringify(rows[0].r) })
      }
      const session = url.searchParams.get('session_id')?.slice(3), id = url.searchParams.get('id')?.slice(3)
      const { rows } = name === 'inventory_items'
        ? await db.query(`SELECT * FROM inventory_items WHERE session_id=$1 ${url.searchParams.has('or') ? 'AND (product IS NULL OR quantity IS NULL)' : ''} ORDER BY scanned_at DESC`, [session])
        : name === 'inventory_sessions' ? await db.query('SELECT * FROM inventory_sessions WHERE $1::uuid IS NULL OR id=$1 ORDER BY started_at DESC', [id ?? null])
        : name === 'production_jobs' ? await db.query('SELECT assortment_name, multiplier FROM production_jobs') : { rows: [] }
      const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
      return route.fulfill({ headers, body: JSON.stringify(single ? rows[0] ?? null : rows) })
    } catch (e) { return route.fulfill({ status: 400, headers, body: JSON.stringify({ message: (e as Error).message, code: 'P0001' }) }) }
  })
  await page.goto('/tests/inventory.html')
  await page.getByLabel(/Kto skanuje/).fill(person)
  await page.getByRole('button', { name: /i skanuj/ }).click()
  await expect(page.getByText('Skanuj etykiety jedna po drugiej')).toBeVisible()
  return { page, net, context }
}
/** Czytnik jako klawiatura: prawdziwe klawisze, bez klikania w pole. */
const scan = async (page: Page, code: string, end: string | null = 'Enter') => { await page.keyboard.type(code); if (end) await page.keyboard.press(end) }
const last = (page: Page) => page.getByRole('status', { name: 'Ostatni skan' })

test('two people scan at once and a container is counted once', async ({ browser }) => {
  const db = await inventoryDb()
  const jan = await device(browser, db, 'Jan'), ewa = await device(browser, db, 'Ewa')
  await scan(jan.page, '39149'); await scan(jan.page, '39150')
  await expect(last(jan.page)).toContainText('39150')
  await scan(ewa.page, 'ZLEC:Z/60/12/26;SERIA:39149;Igla:1')
  await expect(last(ewa.page)).toContainText('JUŻ POLICZONE')
  await expect(last(ewa.page)).toContainText('Jan')
  await scan(ewa.page, '39151')
  await expect(last(ewa.page)).toContainText('IS PRO 150 cm · 700 szt.')
  await expect(jan.page.getByRole('region', { name: 'Wynik' })).toContainText(/2\s?100/, { timeout: 10_000 })
  await ewa.page.screenshot({ path: 'test-results/inventory-scan.png', fullPage: true })

  // Zakończenie na jednym urządzeniu zatrzymuje drugie.
  await jan.page.getByRole('button', { name: 'Zakończ inwentaryzację' }).click()
  await expect(ewa.page.getByRole('region', { name: 'Zakończone' })).toBeVisible({ timeout: 10_000 })
  await jan.context.close(); await ewa.context.close(); await db.close()
})

test('scans survive lost Wi-Fi, a lost reply and a page reload', async ({ browser }) => {
  const db = await inventoryDb()
  const { page, net, context } = await device(browser, db, 'Jan')
  net.loseReply = true
  await scan(page, '39149')
  await expect(last(page)).toContainText('POLICZONE', { timeout: 10_000 })
  await expect(last(page)).not.toContainText('JUŻ')
  net.offline = true
  await scan(page, '39150'); await scan(page, '39151')
  await expect(page.getByText(/Czeka na wysłanie: 2/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Zakończ inwentaryzację' })).toBeDisabled()
  net.offline = false
  await page.reload()
  await page.getByRole('button', { name: /i skanuj/ }).click()
  await expect(page.getByRole('region', { name: 'Wynik' })).toContainText(/2\s?100/, { timeout: 10_000 })
  await context.close(); await db.close()
})

test('unknown codes, shared numbers, extra cartons and a scan during editing', async ({ browser }) => {
  const db = await inventoryDb()
  await db.query(`SELECT * FROM inventory_labels_import('t', '[{"series":"39151","product":"Air Pass","quantity":700,"order_number":"Z/07/11/26"}]')`)
  const { page, context } = await device(browser, db, 'Jan')
  await scan(page, '39151')
  const choice = page.getByRole('group', { name: 'Wybierz wyrób 39151' })
  await expect(choice.getByRole('button', { name: /IS PRO 150 cm/ })).toContainText('Z/60/12/26')
  await page.screenshot({ path: 'test-results/inventory-choice.png', fullPage: true })
  await choice.getByRole('button', { name: /Air Pass/ }).click()
  await expect(last(page)).toContainText('Air Pass · 700 szt.')
  // Air Pass wstrzymany; zestaw o tym samym numerze z innego zlecenia zostaje zwolniony.
  await db.query(`INSERT INTO inventory_holds(series_number, order_number, source) VALUES('39151','Z/07/11/26','t')`)
  await scan(page, '39151')
  await choice.getByRole('button', { name: /Air Pass/ }).click()
  await expect(last(page)).toContainText('Wstrzymany')
  await scan(page, '39151')
  await choice.getByRole('button', { name: /IS PRO 150 cm/ }).click()
  await expect(last(page)).toContainText('Zwolniony')
  await expect(page.getByRole('row', { name: /Air Pass/ })).toContainText('Wstrzymany', { timeout: 10_000 })
  await expect(page.getByText('W tym wstrzymane sztuki')).toBeVisible()
  await page.screenshot({ path: 'test-results/inventory-status.png', fullPage: true })
  await scan(page, '04101')
  await page.getByRole('group', { name: 'Wybierz wyrób 04101' }).getByRole('button', { name: /Komora/ }).click()
  await expect(last(page)).toContainText('Komora IS PRO · 480 szt.')
  await scan(page, 'DREN-77')
  await page.getByRole('button', { name: 'Zaznacz wszystkie' }).click()
  await page.getByRole('button', { name: /Uzupełnij zaznaczone/ }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Sztuk w opakowaniu').fill('5')
  await scan(page, '39149')
  await expect(last(page)).toContainText('Trwa edycja')
  await expect(form.getByLabel('Sztuk w opakowaniu')).toHaveValue('')
  await form.getByLabel('Wyrób').fill('Dren')
  await form.getByLabel('Sztuk w opakowaniu').fill('1000')
  await form.getByRole('button', { name: 'Zapisz' }).click()
  await expect(form).toBeHidden()
  await scan(page, 'DREN-77')
  await page.getByRole('button', { name: /kolejny karton/ }).click()
  await expect(last(page)).toContainText('Razem kartonów z tym kodem: 2')
  await expect(page.getByRole('row', { name: /Dren/ })).toContainText(/2\s?000/)
  await page.screenshot({ path: 'test-results/inventory-mixed.png', fullPage: true })
  await context.close(); await db.close()
})

const QR = 'ZLEC:Z/60/12/26;SERIA:39149;Osl.igly:2511;Zatyczka:2512;Igla:2513;Komora:2514;Osl.LL:2515;Lacznik:2516;Regulator:2517;Rolka:2518;Tasma:-;Filtr pow.:2519;Filtr pl.:2520;Rozpuszcz.:-;D1L:777;D1P:777;D2L:778;D2P:778;D3L:779;D3P:779;D4L:780;D4P:780'
test('QR works from slow, stalling, Enter-less and Android scanners', async ({ browser }) => {
  const db = await inventoryDb()
  const { page, context } = await device(browser, db, 'Jan')
  // Bez Entera, z zacięciem w połowie dłuższym niż dawny limit 60 ms.
  await page.keyboard.type(QR.slice(0, 60)); await page.waitForTimeout(400); await page.keyboard.type(QR.slice(60))
  await expect(last(page)).toContainText('IS PRO 150 cm · 700 szt.')
  await expect(last(page)).toContainText('39149')
  // Długi kod ze zlecenia z zacięciem w środku to jeden pojemnik, a nie dwa „inne kody”.
  await page.keyboard.type('Z/24/03'); await page.waitForTimeout(700); await page.keyboard.type('/25/96/11/02')
  await expect(last(page)).toContainText('Z/24/03/25/96/11/02')
  // Sama końcówka (początek zginął w czytniku) nie jest liczona.
  await scan(page, '/25/96/11/03'); await expect(last(page)).toContainText('NIE POLICZONO')
  // Kod kreskowy bez Entera, z Tabem, wolno z Enterem.
  await scan(page, '39150', null); await expect(last(page)).toContainText('39150')
  await scan(page, '39151', 'Tab'); await expect(last(page)).toContainText('39151')
  await page.keyboard.type('04102', { delay: 120 }); await page.keyboard.press('Enter'); await expect(last(page)).toContainText('04102')
  // Terminal z Androidem wstawia cały tekst naraz, bez zdarzeń klawiszy.
  await page.keyboard.insertText(QR); await expect(last(page)).toContainText('JUŻ POLICZONE')
  // Urwany QR nie jest liczony, a fokus na przycisku nie przeszkadza.
  await page.getByRole('button', { name: 'Podsumowanie (Excel)' }).focus()
  await scan(page, QR.slice(60)); await expect(last(page)).toContainText('odczytany niecały')
  await expect(page.getByRole('region', { name: 'Wynik' })).toContainText(/2\s?600/)
  await page.screenshot({ path: 'test-results/inventory-qr.png', fullPage: true })
  await context.close(); await db.close()
})

test('barcode 39123 unknown to the system shows up at once and its QR fills in the product', async ({ browser }) => {
  const db = await inventoryDb()
  const { page, context } = await device(browser, db, 'Jan')
  await scan(page, '39123', null)
  await expect(last(page)).toContainText('POLICZONE')
  await expect(last(page)).toContainText('39123')
  await expect(page.getByRole('region', { name: 'Do uzupełnienia' })).toContainText('39123')
  await scan(page, QR.replace('39149', '39123'))
  await expect(last(page)).toContainText('UZUPEŁNIONO')
  await expect(page.getByRole('region', { name: 'Do uzupełnienia' })).toBeHidden()
  await expect(page.getByRole('row', { name: /IS PRO 150 cm/ })).toContainText('700')
  await context.close(); await db.close()
})
