// A tiny shop with a real bug, the real Sentry browser SDK and the real Sentry Node SDK.
//
// With SENTRY_DSN set, errors go to your Sentry project. Without it, they go to a stand-in for
// Sentry's ingest that this server hosts itself, so the demo runs with no account.
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Sentry from '@sentry/node';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4572);
const dsn = process.env.SENTRY_DSN || `http://demo@127.0.0.1:${port}/1`;
const standInLog = process.env.SENTRY_STANDIN_LOG;

Sentry.init({ dsn, tracesSampleRate: 1.0 });

const bundle = await build({
  entryPoints: [join(here, 'client.js')],
  bundle: true,
  format: 'iife',
  write: false,
  logLevel: 'silent',
});
const clientJs = bundle.outputFiles[0].text;

const page = `<!doctype html>
<html>
  <head><title>Demo shop</title></head>
  <body>
    <h1>Demo shop</h1>
    <button id="pay">Pay</button>
    <p id="status" data-testid="status">Not paid</p>
    <script>window.__SENTRY_DSN__ = ${JSON.stringify(dsn)};</script>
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

// The stand-in keeps only what the end-to-end check compares: each event's type, message and trace id.
function logEnvelope(body) {
  if (!standInLog) return;
  const lines = body.split('\n');
  for (let i = 1; i + 1 < lines.length; i += 2) {
    try {
      const item = JSON.parse(lines[i]);
      const payload = JSON.parse(lines[i + 1]);
      if (item.type !== 'event') continue;
      appendFileSync(
        standInLog,
        `${JSON.stringify({
          platform: payload.platform,
          message: payload.exception?.values?.[0]?.value ?? payload.message ?? null,
          traceId: payload.contexts?.trace?.trace_id ?? null,
        })}\n`
      );
    } catch {
      // Not an event item (a session, a span batch, a binary attachment).
    }
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  if (pathname === '/client.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(clientJs);

  if (pathname === '/api/checkout' && req.method === 'POST') {
    // Continue the trace the browser started, so this error carries the same trace id as the request.
    Sentry.continueTrace({ sentryTrace: req.headers['sentry-trace'], baggage: req.headers.baggage }, () => {
      Sentry.captureException(new Error('Payment provider timed out'));
    });
    await Sentry.flush(2000);
    return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"payment failed"}');
  }

  if (/^\/api\/\d+\/envelope\/$/.test(pathname) && req.method === 'POST') {
    logEnvelope(await readBody(req));
    return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  }

  return res.writeHead(404).end();
});

server.listen(port, '127.0.0.1', () => console.log(`Demo shop on http://127.0.0.1:${port}`));
