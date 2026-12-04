import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser', workers: 1, timeout: 30000,
  use: { channel: 'chrome', headless: true, baseURL: 'http://localhost:4329', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'node tests/fixture-server.js', url: 'http://localhost:4329/api/session', timeout: 30000, reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 } },
});
