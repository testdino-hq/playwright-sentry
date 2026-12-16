// A small store with one real bug, the real Sentry browser SDK and the real Sentry Node SDK.
//
// With SENTRY_DSN set, errors go to your Sentry project. Without it, they go to a stand-in for
// Sentry's ingest that this server hosts itself, so the demo runs with no account.
// Set SENTRY_DSN_SERVER too if your backend reports to a different project than your frontend.
import { appendFileSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Sentry from '@sentry/node';
import { build } from 'esbuild';
import { calculateTax } from './tax.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4572);
const dsn = process.env.SENTRY_DSN || `http://demo@127.0.0.1:${port}/1`;
const standInLog = process.env.SENTRY_STANDIN_LOG;
const environment = process.env.SENTRY_ENVIRONMENT || 'playwright-sentry-demo';

Sentry.init({
  dsn: process.env.SENTRY_DSN_SERVER || dsn,
  environment,
  tracesSampleRate: 1.0,
  // Report file paths relative to this folder, not the path on the machine that ran the demo.
  integrations: [Sentry.rewriteFramesIntegration({ root: here })],
});

const PRODUCTS = [
  { id: 'mug', name: 'Test Runner Mug', price: 14 },
  { id: 'tee', name: 'Flaky Test Tee', price: 24 },
  { id: 'cap', name: 'Green Build Cap', price: 18 },
];
const COUNTRIES = [
  ['US', 'United States'],
  ['DE', 'Germany'],
  ['IN', 'India'],
];

const bundle = await build({
  entryPoints: [join(here, 'client.js')],
  bundle: true,
  format: 'iife',
  write: false,
  logLevel: 'silent',
});
const clientJs = bundle.outputFiles[0].text;
const logo = readFileSync(join(here, 'testdino-logo.svg'));

const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Dino Store</title>
    <style>
      body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #111; background: #fafafa; }
      header { display: flex; align-items: center; gap: 16px; padding: 16px 32px; background: #fff; border-bottom: 1px solid #e5e5e5; }
      header img { height: 28px; }
      header span { color: #666; font-size: 14px; }
      main { max-width: 880px; margin: 32px auto; padding: 0 32px; }
      h1 { font-size: 28px; margin: 0 0 24px; }
      .products { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
      .card { background: #fff; border: 1px solid #e5e5e5; border-radius: 10px; padding: 20px; }
      .card h2 { font-size: 17px; margin: 0 0 4px; }
      .card p { margin: 0 0 16px; color: #555; }
      button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid #111; background: #111; color: #fff; cursor: pointer; }
      button:disabled { opacity: 0.4; cursor: default; }
      .checkout { margin-top: 32px; background: #fff; border: 1px solid #e5e5e5; border-radius: 10px; padding: 20px; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
      select { font: inherit; padding: 8px; border-radius: 8px; border: 1px solid #ccc; }
      #status { margin: 24px 0 0; font-size: 18px; font-weight: 600; min-height: 28px; }
    </style>
  </head>
  <body>
    <header><img src="/testdino-logo.svg" alt="TestDino" /><span>Dino Store · demo shop</span></header>
    <main>
      <h1>Shop</h1>
      <div class="products">
        ${PRODUCTS.map(
          (p) =>
            `<div class="card"><h2>${p.name}</h2><p>$${p.price}.00</p><button data-add="${p.id}" aria-label="Add ${p.name} to cart">Add to cart</button></div>`
        ).join('\n        ')}
      </div>
      <div class="checkout">
        <strong id="cart-count">0 items in cart</strong>
        <label>Ship to
          <select id="country" aria-label="Ship to">
            ${COUNTRIES.map(([code, name]) => `<option value="${code}">${name}</option>`).join('')}
          </select>
        </label>
        <button id="place-order" disabled>Place order</button>
      </div>
      <p id="status" data-testid="status" role="status"></p>
    </main>
    <script>window.__SENTRY_DSN__ = ${JSON.stringify(dsn)}; window.__SENTRY_ENVIRONMENT__ = ${JSON.stringify(environment)};</script>
    <script src="/client.js"></script>
  </body>
</html>`;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

// The stand-in keeps only what the end-to-end check compares: each error's message, top frame and trace id.
function logEnvelope(body) {
  if (!standInLog) return;
  const lines = body.split('\n');
  for (let i = 1; i + 1 < lines.length; i += 2) {
    try {
      const item = JSON.parse(lines[i]);
      if (item.type !== 'event') continue;
      const payload = JSON.parse(lines[i + 1]);
      const exception = payload.exception?.values?.[0];
      appendFileSync(
        standInLog,
        `${JSON.stringify({
          platform: payload.platform,
          type: exception?.type ?? null,
          message: exception?.value ?? payload.message ?? null,
          function: exception?.stacktrace?.frames?.at(-1)?.function ?? null,
          traceId: payload.contexts?.trace?.trace_id ?? null,
        })}\n`
      );
    } catch {
      // Not an error event (a session, a span batch, a binary attachment).
    }
  }
}

function checkout({ items, country }) {
  const subtotal = Object.entries(items).reduce(
    (sum, [id, quantity]) => sum + PRODUCTS.find((p) => p.id === id).price * quantity,
    0
  );
  const tax = calculateTax(subtotal, country);
  return { orderId: `DINO-${Date.now().toString(36).toUpperCase()}`, subtotal, tax, total: subtotal + tax.amount };
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  if (pathname === '/client.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(clientJs);
  if (pathname === '/testdino-logo.svg') return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(logo);

  if (pathname === '/api/checkout' && req.method === 'POST') {
    const order = JSON.parse(await readBody(req));
    // Continue the trace the browser started, so an error here carries the same trace id as the request.
    const result = Sentry.continueTrace(
      { sentryTrace: req.headers['sentry-trace'], baggage: req.headers.baggage },
      () => {
        try {
          return checkout(order);
        } catch (error) {
          Sentry.captureException(error, { tags: { 'shipping.country': order.country } });
          return null;
        }
      }
    );
    if (!result) {
      await Sentry.flush(2000);
      return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"Internal Server Error"}');
    }
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
  }

  if (/^\/api\/\d+\/envelope\/$/.test(pathname) && req.method === 'POST') {
    logEnvelope(await readBody(req));
    return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  }

  return res.writeHead(404).end();
});

server.listen(port, '127.0.0.1', () => console.log(`Dino Store on http://127.0.0.1:${port}`));
