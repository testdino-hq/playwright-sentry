import { defineConfig } from '@playwright/test';
import type { SentryOptions } from '@testdino/playwright-sentry';

const port = 4572;

export default defineConfig<SentryOptions>({
  testDir: './tests',
  outputDir: './test-results',
  workers: 1,
  reporter: [
    ['list'],
    ['json', { outputFile: './test-results/report.json' }],
    ['@testdino/playwright-sentry/reporter'],
  ],
  expect: { timeout: 3000 },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.PW_CHANNEL || undefined,
    // Your Sentry organization slug. With it, each failed test gets a link to its Sentry errors.
    sentryOrg: process.env.SENTRY_ORG || undefined,
  },
  webServer: {
    command: 'node server.mjs',
    cwd: import.meta.dirname,
    url: `http://127.0.0.1:${port}/`,
    env: { PORT: String(port) },
    reuseExistingServer: false,
  },
});
