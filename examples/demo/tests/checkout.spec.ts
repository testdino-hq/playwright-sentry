import { test, expect } from '@testdino/playwright-sentry';

// This test fails, and that is the point of the demo: the page never says "Paid" because the
// checkout API answers 500. The recorder notes the trace id of that request, so the failure can be
// tied to the two errors the app reported to Sentry.
test('customer can pay', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByTestId('status')).toHaveText('Paid');
});
