// These tests fail on purpose: the recorder only writes for a failed test. e2e/run.mjs checks what each one attached.
import { test, expect } from '@testdino/playwright-sentry';

const fail = () => expect('the app', 'intended failure').toBe('working');

test('browser: traced 500, page trace and untraced 502', async ({ page }) => {
  await page.goto('/');
  await page.waitForResponse((r) => r.url().includes('/api/cart'));
  await page.waitForResponse((r) => r.url().includes('/api/untraced'));
  await page.waitForResponse((r) => r.url().includes('/monitoring'));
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
  await page.goto('/');
  await page.waitForResponse((r) => r.url().includes('/api/cart'));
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
  await page.goto('/');
  await page.waitForResponse((r) => r.url().includes('/api/cart'));
  await expect(page.locator('h1')).toHaveText('shop');
});

test('healthy page: traced call that succeeded', async ({ page }) => {
  await page.goto('/healthy');
  await page.waitForResponse((r) => r.url().includes('/api/ok'));
  fail();
});
