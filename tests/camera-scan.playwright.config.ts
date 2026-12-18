import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  testDir: '.', testMatch: 'camera-scan.spec.ts', workers: 1, timeout: 60000,
  outputDir: '../test-results/camera-scan',
  webServer: { command: 'npx vite --config tests/messenger.vite.config.ts', cwd: fileURLToPath(new URL('..', import.meta.url)), url: 'http://127.0.0.1:4181/tests/camera-scan.html', reuseExistingServer: false },
})
