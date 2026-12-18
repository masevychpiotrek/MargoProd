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
    expect(errors).toEqual([])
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
