import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  testDir: '.', testMatch: 'semi-product-scan-ui.spec.ts', workers: 1, timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:4181', channel: 'msedge', screenshot: 'only-on-failure' },
  outputDir: '../test-results/semi-product-scan',
  webServer: { command: 'npx vite --config tests/messenger.vite.config.ts', cwd: fileURLToPath(new URL('..', import.meta.url)), url: 'http://127.0.0.1:4181/tests/semi-product-scan.html', reuseExistingServer: false },
  projects: [{ name: 'desktop', use: { viewport: { width: 1280, height: 1000 } } }],
})
