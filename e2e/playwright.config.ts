import { defineConfig } from '@playwright/test';

const port = 4571;

export default defineConfig({
  testDir: './specs',
  outputDir: './test-results',
  workers: 1,
  retries: 0,
  timeout: 15_000,
  reporter: [['json', { outputFile: './test-results/report.json' }], ['@testdino/playwright-sentry/reporter']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // Set PW_CHANNEL=chrome to use an installed Chrome instead of downloading Chromium.
    channel: process.env.PW_CHANNEL || undefined,
    sentryOrg: 'acme',
  } as never,
  webServer: {
    command: `node app.mjs`,
    cwd: import.meta.dirname,
    url: `http://127.0.0.1:${port}/healthy`,
    env: { PORT: String(port) },
    reuseExistingServer: false,
  },
});
