import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  testDir: '.', testMatch: 'syringe-day-report-ui.spec.ts', workers: 2, fullyParallel: true, timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:4181', channel: 'msedge', screenshot: 'only-on-failure' },
  outputDir: '../test-results/syringe-day-report',
  webServer: { command: 'npx vite --config tests/messenger.vite.config.ts', cwd: fileURLToPath(new URL('..', import.meta.url)), url: 'http://127.0.0.1:4181/tests/syringe-day-report.html', reuseExistingServer: false },
  projects: [{ name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } }, { name: 'mobile', use: { viewport: { width: 390, height: 844 } } }],
})
