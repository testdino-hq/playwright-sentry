// These tests fail on purpose: the recorder only writes for a failed test. e2e/run.mjs checks what each one attached.
import type { Page } from '@playwright/test';
import { test, expect } from '@testdino/playwright-sentry';

const fail = () => expect('the app', 'intended failure').toBe('working');

// Start waiting before the page loads: a response that lands before the wait is registered is never seen.
function responses(page: Page, ...parts: string[]): Promise<unknown> {
  return Promise.all(parts.map((part) => page.waitForResponse((r) => r.url().includes(part))));
}

test('browser: traced 500, page trace and untraced 502', async ({ page }) => {
  const seen = responses(page, '/api/cart', '/api/untraced', '/monitoring');
  await page.goto('/');
  await seen;
  fail();
});

test('browser: server-rendered error page', async ({ page }) => {
  await page.goto('/ssr');
  await expect(page.locator('body')).toHaveText('Server error');
  fail();
});

test('browser: a context the test opens itself', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen = responses(page, '/api/cart', '/api/untraced', '/monitoring');
  await page.goto('/');
  await seen;
  await context.close();
  fail();
});

test('api: request fixture adds a trace header', async ({ request }) => {
  const response = await request.get('/api/echo?email=person@example.com');
  const { trace } = (await response.json()) as { trace: string | null };
  expect(trace, 'the server received a sentry-trace header').toMatch(/^[0-9a-f]{32}-[0-9a-f]{16}$/);
  test.info().annotations.push({ type: 'sent-trace', description: trace! });
  fail();
});

test('passing test attaches nothing', async ({ page }) => {
  const seen = responses(page, '/api/cart');
  await page.goto('/');
  await seen;
  await expect(page.locator('h1')).toHaveText('shop');
});

test('healthy page: traced call that succeeded', async ({ page }) => {
  const seen = responses(page, '/api/ok');
  await page.goto('/healthy');
  await seen;
  fail();
});
