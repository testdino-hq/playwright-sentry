import * as Sentry from '@sentry/browser';

Sentry.init({
  dsn: window.__SENTRY_DSN__,
  environment: window.__SENTRY_ENVIRONMENT__,
  integrations: [Sentry.browserTracingIntegration()],
  // A low rate is enough: the trace id is sent on requests whether or not the trace is sampled.
  tracesSampleRate: 1.0,
  // Same-origin calls get the header by default. List your API here when it is on another domain.
  tracePropagationTargets: [/^\//],
});

const cart = new Map();
const status = document.querySelector('#status');

function renderCart() {
  const count = [...cart.values()].reduce((sum, n) => sum + n, 0);
  document.querySelector('#cart-count').textContent = `${count} ${count === 1 ? 'item' : 'items'} in cart`;
  document.querySelector('#place-order').disabled = count === 0;
}

for (const button of document.querySelectorAll('[data-add]')) {
  button.addEventListener('click', () => {
    cart.set(button.dataset.add, (cart.get(button.dataset.add) ?? 0) + 1);
    renderCart();
  });
}

document.querySelector('#place-order').addEventListener('click', async () => {
  status.textContent = 'Placing your order…';
  const response = await fetch('/api/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items: Object.fromEntries(cart), country: document.querySelector('#country').value }),
  });
  if (!response.ok) {
    status.textContent = 'Something went wrong. Please try again.';
    Sentry.captureException(new Error(`Checkout failed: server answered ${response.status}`));
    return;
  }
  const { orderId } = await response.json();
  status.textContent = `Order confirmed: ${orderId}`;
});

renderCart();
