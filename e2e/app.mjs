// A stand-in app for the end-to-end run. It behaves like an app with the Sentry SDK without needing a Sentry
// account: its pages send a sentry-trace header on API calls and post an envelope the way the browser SDK does.
import http from 'node:http';

export const TRACE_API = '1'.repeat(32);
export const TRACE_PAGE = '2'.repeat(32);
export const TRACE_SSR = '3'.repeat(32);
const SECRET = 'person@example.com';

const shop = `<!doctype html><html><head><title>shop</title></head><body><h1>shop</h1><script>
  fetch('/api/cart?email=${SECRET}', { headers: { 'sentry-trace': '${TRACE_API}-aaaaaaaaaaaaaaaa-1' } }).catch(() => {});
  fetch('/api/untraced?email=${SECRET}').catch(() => {});
  fetch('/monitoring', { method: 'POST', body:
    JSON.stringify({ event_id: 'e1', sent_at: new Date().toISOString(), sdk: { name: 'sentry.javascript.browser' }, trace: { trace_id: '${TRACE_PAGE}' } }) +
    '\\n{"type":"event"}\\n{"message":"TypeError: cart is undefined","user":{"email":"${SECRET}"}}' }).catch(() => {});
</script></body></html>`;

const healthy = `<!doctype html><html><head><title>ok</title></head><body><h1>ok</h1><script>
  fetch('/api/ok', { headers: { 'sentry-trace': '${TRACE_API}-aaaaaaaaaaaaaaaa-1' } }).catch(() => {});
</script></body></html>`;

// Crashes the way a React app does: an error boundary logs one exception, then an event handler throws another.
const crash = `<!doctype html><html><head><title>crash</title></head><body><h1>crash</h1><script>
  fetch('/api/ok', { headers: { 'sentry-trace': '${TRACE_API}-aaaaaaaaaaaaaaaa-1' } }).catch(() => {});
  console.error('TypeError: Cannot read properties of undefined (reading \\'min\\')\\n    at Delivery (main.js:1:1)');
  setTimeout(() => { throw new RangeError('total is out of range'); }, 0);
</script></body></html>`;

const ssrError = `<!doctype html><html><head><meta name="sentry-trace" content="${TRACE_SSR}-bbbbbbbbbbbbbbbb-1"></head><body>Server error</body></html>`;

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const html = (status, body) => res.writeHead(status, { 'content-type': 'text/html' }).end(body);
  if (pathname === '/') return html(200, shop);
  if (pathname === '/healthy') return html(200, healthy);
  if (pathname === '/crash') return html(200, crash);
  if (pathname === '/ssr') return html(500, ssrError);
  if (pathname === '/api/cart') return res.writeHead(500).end('boom');
  if (pathname === '/api/untraced') return res.writeHead(502).end('bad gateway');
  if (pathname === '/api/echo')
    return res
      .writeHead(500, { 'content-type': 'application/json' })
      .end(JSON.stringify({ trace: req.headers['sentry-trace'] ?? null }));
  return res.writeHead(200).end('ok');
});

server.listen(Number(process.env.PORT ?? 4571), '127.0.0.1');
