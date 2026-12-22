import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  testDir: '.', testMatch: 'manager-close-shift-ui.spec.ts', workers: 1, timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:4181', channel: 'msedge', screenshot: 'only-on-failure', viewport: { width: 1400, height: 1000 } },
  outputDir: '../test-results/manager-close-shift',
  webServer: { command: 'npx vite --config tests/messenger.vite.config.ts', cwd: fileURLToPath(new URL('..', import.meta.url)), url: 'http://127.0.0.1:4181/tests/manager-close-shift.html', reuseExistingServer: false, timeout: 240000 },
})
