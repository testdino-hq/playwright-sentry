import * as Sentry from '@sentry/browser';

Sentry.init({
  dsn: window.__SENTRY_DSN__,
  integrations: [Sentry.browserTracingIntegration()],
  // A low rate is enough: the trace id is sent on requests whether or not the trace is sampled.
  tracesSampleRate: 1.0,
  // Same-origin calls get the header by default. List your API here when it is on another domain.
  tracePropagationTargets: [/^\//],
});

document.querySelector('#pay').addEventListener('click', async () => {
  const response = await fetch('/api/checkout', { method: 'POST' });
  // The bug: nothing handles a failed payment, so the page never changes and this error goes to Sentry.
  if (!response.ok) throw new Error('Checkout failed');
  document.querySelector('#status').textContent = 'Paid';
});
