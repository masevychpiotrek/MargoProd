import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  testDir: '.', testMatch: 'jobs-by-manager-ui.spec.ts', workers: 1, timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:4181', channel: 'msedge', screenshot: 'only-on-failure' },
  outputDir: '../test-results/jobs-by-manager',
  webServer: { command: 'npx vite --config tests/messenger.vite.config.ts', cwd: fileURLToPath(new URL('..', import.meta.url)), url: 'http://127.0.0.1:4181/tests/jobs-by-manager.html', reuseExistingServer: false, timeout: 240000 },
  projects: [{ name: 'tablet', use: { viewport: { width: 1500, height: 1000 }, hasTouch: true } }],
})
