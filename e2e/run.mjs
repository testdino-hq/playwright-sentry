// Runs the end-to-end specs in a real browser and checks what each failed test attached.
// The specs fail on purpose, so Playwright's own exit code is not the result: this script's is.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const here = dirname(fileURLToPath(import.meta.url));
const TRACE_API = '1'.repeat(32);
const TRACE_PAGE = '2'.repeat(32);
const TRACE_SSR = '3'.repeat(32);

// Playwright loads a reporter by package name, so link this package into node_modules under its own name.
// The specs and the reporter then load the built files through the same exports map a user's install would.
const scope = join(here, '../node_modules/@testdino');
mkdirSync(scope, { recursive: true });
if (!existsSync(join(scope, 'playwright-sentry')))
  symlinkSync(join(here, '..'), join(scope, 'playwright-sentry'), 'dir');

rmSync(join(here, 'test-results'), { recursive: true, force: true });
const run = spawnSync('npx', ['playwright', 'test', '-c', join(here, 'playwright.config.ts')], {
  cwd: join(here, '..'),
  encoding: 'utf8',
  env: { ...process.env, FORCE_COLOR: '0' },
});
const output = `${run.stdout}\n${run.stderr}`;

const schema = JSON.parse(readFileSync(join(here, '../schema/testdino-sentry.v1.schema.json'), 'utf8'));
const validate = new Ajv2020().compile(schema);

let report;
try {
  report = JSON.parse(readFileSync(join(here, 'test-results/report.json'), 'utf8'));
} catch {
  console.error(output);
  console.error('FAIL: Playwright wrote no report.');
  process.exit(1);
}

const results = new Map();
const walk = (suite) => {
  for (const child of suite.suites ?? []) walk(child);
  for (const spec of suite.specs ?? []) {
    const result = spec.tests[0].results.at(-1);
    const attachment = (name) => result.attachments.find((a) => a.name === name);
    const noteFile = attachment('testdino-sentry.json');
    const raw = noteFile ? readFileSync(noteFile.path, 'utf8') : null;
    const link = attachment('sentry-errors');
    results.set(spec.title, {
      status: result.status,
      raw,
      note: raw ? JSON.parse(raw) : null,
      link: link ? Buffer.from(link.body, 'base64').toString('utf8') : null,
      annotations: spec.tests[0].annotations,
    });
  }
};
for (const suite of report.suites) walk(suite);

const failures = [];
let checks = 0;
const check = (name, ok, detail = '') => {
  checks += 1;
  if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
};
const get = (title) => {
  const r = results.get(title);
  check(`"${title}" ran`, Boolean(r));
  return r ?? { note: null, raw: '', link: null, annotations: [] };
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. A page whose app sends a traced call, an untraced failing call and a Sentry envelope.
{
  const r = get('browser: traced 500, page trace and untraced 502');
  check('browser: failed as intended', r.status === 'failed', r.status);
  check('browser: note matches the schema', r.note && validate(r.note), JSON.stringify(validate.errors));
  check(
    'browser: traced call recorded',
    same(r.note?.calls, [{ traceId: TRACE_API, method: 'GET', path: '/api/cart', status: 500 }]),
    JSON.stringify(r.note?.calls)
  );
  check(
    'browser: page trace read from the envelope',
    same(r.note?.pageTraces, [TRACE_PAGE]),
    JSON.stringify(r.note?.pageTraces)
  );
  check(
    'browser: untraced 502 recorded',
    same(r.note?.untraced, [{ method: 'GET', path: '/api/untraced', status: 502 }]),
    JSON.stringify(r.note?.untraced)
  );
  check(
    'browser: no query string, email or event body in the note',
    !/person@example\.com|email=|TypeError|\?/.test(r.raw ?? ''),
    r.raw
  );
  check(
    'browser: link searches both traces in the right org',
    r.link ===
      `https://acme.sentry.io/issues/?query=${encodeURIComponent(`trace:[${TRACE_API},${TRACE_PAGE}]`)}&statsPeriod=14d`,
    r.link
  );
}

// 2. A page the server failed to render, known only by its meta tag.
{
  const r = get('browser: server-rendered error page');
  check(
    'ssr: failed page recorded by its meta tag',
    same(r.note?.calls, [{ traceId: TRACE_SSR, method: 'GET', path: '/ssr', status: 500 }]),
    r.raw
  );
  check('ssr: not listed as untraced', r.note?.untraced === undefined, r.raw);
}

// 3. A context the test made with browser.newContext().
{
  const r = get('browser: a context the test opens itself');
  check(
    'own context: traced call recorded',
    r.note?.calls?.some((c) => c.traceId === TRACE_API && c.path === '/api/cart' && c.status === 500),
    r.raw
  );
}

// 4. An API test: the fixture adds the header, and records the id it sent.
{
  const r = get('api: request fixture adds a trace header');
  const sent = r.annotations.find((a) => a.type === 'sent-trace')?.description ?? '';
  check('api: the server received a trace header', /^[0-9a-f]{32}-[0-9a-f]{16}$/.test(sent), sent);
  check(
    'api: the recorded id is the one sent',
    same(r.note?.calls, [{ traceId: sent.slice(0, 32), method: 'GET', path: '/api/echo', status: 500 }]),
    r.raw
  );
  check('api: note matches the schema', r.note && validate(r.note), JSON.stringify(validate.errors));
  check('api: no query string in the note', !/email|\?/.test(r.raw ?? ''), r.raw);
}

// 5. A passing test writes nothing.
{
  const r = get('passing test attaches nothing');
  check('passing: passed', r.status === 'passed', r.status);
  check('passing: no note', r.note === null);
  check('passing: no link', r.link === null);
}

// 6. A traced call that succeeded is recorded, with nothing flagged.
{
  const r = get('healthy page: traced call that succeeded');
  check(
    'healthy: 200 call recorded',
    same(r.note?.calls, [{ traceId: TRACE_API, method: 'GET', path: '/api/ok', status: 200 }]),
    r.raw
  );
}

// 7. The terminal summary.
check('summary: counts the failed tests', output.includes('Sentry: 5 failed tests recorded'), 'missing count line');
check(
  'summary: names a test by file, line and title',
  /✘ recorder\.spec\.ts:\d+ › browser: traced 500, page trace and untraced 502/.test(output)
);
check('summary: lists the failed traced call', output.includes('500  GET /api/cart'));
check('summary: prints the Sentry link', output.includes('Open in Sentry: https://acme.sentry.io/issues/?query='));
check(
  'summary: explains the setup gap',
  output.includes('502  GET /api/untraced') && output.includes('tracePropagationTargets')
);
check(
  'summary: says when no traced request failed',
  output.includes('No traced request failed with a server error (1 trace).')
);
check(
  'summary: passing test is not listed',
  !output.slice(output.indexOf('Sentry: 5 failed')).includes('passing test attaches nothing')
);

if (failures.length > 0) {
  console.error(output);
  console.error(`\nFAIL: ${failures.length} of ${checks} checks`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`PASS: ${checks} checks across ${results.size} tests in a real browser`);
