import { test, expect, chromium } from '@playwright/test'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Sztuczna kamera Chromium odtwarza w pętli klatki z pliku .y4m: zdjęcie etykiety poka-yoke (poziomo, pionowo,
// tablet pionowo, lekko przekrzywione). Pliki leżą lokalnie w test-results/camera; bez nich test jest pomijany.
const frames = (name: string) => fileURLToPath(new URL(`../test-results/camera/${name}.y4m`, import.meta.url))
test.skip(!existsSync(frames('horizontal')), 'brak klatek sztucznej kamery w test-results/camera')

for (const orientation of ['horizontal', 'vertical', 'portrait-horizontal', 'portrait-vertical', 'vertical-tilted'] as const) {
  test(`camera reads the poka-yoke label held ${orientation}`, async () => {
    const browser = await chromium.launch({
      channel: 'msedge',
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${frames(orientation)}`],
    })
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto('http://127.0.0.1:4181/tests/camera-scan.html')
    await expect.poll(() => page.evaluate(() => (window as unknown as { detected: string[] }).detected), { timeout: 15000 }).toContain('PYA301')
    await expect(page.getByRole('alert')).toHaveCount(0)
    if (orientation === 'horizontal') await page.screenshot({ path: fileURLToPath(new URL('../test-results/camera-scan/aim-frame.png', import.meta.url)) })
    expect(errors).toEqual([])
    await browser.close()
  })
}

// Stare etykiety (kod PY-A3-01, cieńsze kreski) - tablet bliżej etykiety (ok. 8 px na mm).
for (const name of ['old-h-8', 'old-v-8'] as const) {
  test(`camera reads an old dashed label (${name})`, async () => {
    const browser = await chromium.launch({
      channel: 'msedge',
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${frames(name)}`],
    })
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:4181/tests/camera-scan.html')
    await expect.poll(() => page.evaluate(() => (window as unknown as { detected: string[] }).detected), { timeout: 15000 }).toContain('PY-A3-01')
    await browser.close()
  })
}

// Etykiety miejsc z kodem QR (domyślne od wersji z QR): każdy kąt, także 45° i do góry nogami, i z daleka (3 px na mm, pod kątem 30°).
for (const name of ['qr-0', 'qr-90', 'qr-180', 'qr-45', 'qr-far'] as const) {
  test(`camera reads a QR slot label (${name})`, async () => {
    const browser = await chromium.launch({
      channel: 'msedge',
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${frames(name)}`],
    })
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:4181/tests/camera-scan.html')
    await expect.poll(() => page.evaluate(() => (window as unknown as { detected: string[] }).detected), { timeout: 15000 }).toContain('PY-A3-01')
    await browser.close()
  })
}

test('camera keeps scanning after frames without any code', async () => {
  const browser = await chromium.launch({
    channel: 'msedge',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${frames('blank-then-vertical')}`],
  })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:4181/tests/camera-scan.html')
  await expect.poll(() => page.evaluate(() => (window as unknown as { detected: string[] }).detected), { timeout: 20000 }).toContain('PYA301')
  await browser.close()
})

test('uses the system barcode reader when the browser has one (Android Chrome) and reads old dashed labels', async () => {
  const browser = await chromium.launch({
    channel: 'msedge',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${frames('blank')}`],
  })
  const page = await browser.newPage()
  // Podstawiony BarcodeDetector: po chwili „widzi” starą etykietę z myślnikami, potem nową.
  await page.addInitScript(() => {
    let calls = 0
    class FakeDetector {
      static async getSupportedFormats() { return ['code_128', 'ean_13', 'qr_code'] }
      constructor(options: { formats: string[] }) { (window as unknown as { formats: string[] }).formats = options.formats }
      async detect(video: HTMLVideoElement) {
        if (!(video.srcObject instanceof MediaStream)) throw new Error('brak obrazu z aparatu')
        calls++
        return calls === 3 ? [{ rawValue: 'PY-A3-01' }] : calls === 6 ? [{ rawValue: 'PYA302' }] : []
      }
    }
    ;(window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = FakeDetector
  })
  await page.goto('http://127.0.0.1:4181/tests/camera-scan.html')
  await expect.poll(() => page.evaluate(() => (window as unknown as { detected: string[] }).detected), { timeout: 10000 }).toEqual(['PY-A3-01', 'PYA302'])
  expect(await page.evaluate(() => (window as unknown as { formats: string[] }).formats)).toEqual(['code_128', 'ean_13', 'qr_code'])
  await browser.close()
})
