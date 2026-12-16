import { test, expect } from '@testdino/playwright-sentry';

async function order(page: import('@playwright/test').Page, country: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Flaky Test Tee to cart' }).click();
  await page.getByLabel('Ship to').selectOption({ label: country });
  await page.getByRole('button', { name: 'Place order' }).click();
}

test('a customer in Germany can place an order', async ({ page }) => {
  await order(page, 'Germany');
  await expect(page.getByRole('status')).toContainText('Order confirmed');
});

// This test fails, and that is the point of the demo. Playwright can only say the text was wrong.
// The reason is on the server, and the recorder links the failure to it.
test('a customer in India can place an order', async ({ page }) => {
  await order(page, 'India');
  await expect(page.getByRole('status')).toContainText('Order confirmed');
});
