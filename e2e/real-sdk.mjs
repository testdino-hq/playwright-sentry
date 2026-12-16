// Runs the demo shop, which uses the real Sentry browser and Node SDKs, and checks that the trace ids the
// recorder wrote down are the ones those SDKs put on the errors they sent. Errors go to a stand-in for
// Sentry's ingest inside the demo server, so no Sentry account is needed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

await import('../scripts/link-self.mjs');

const here = dirname(fileURLToPath(import.meta.url));
const demo = join(here, '../examples/demo');
const log = join(demo, 'test-results/sentry-events.jsonl');

rmSync(join(demo, 'test-results'), { recursive: true, force: true });
const run = spawnSync('npx', ['playwright', 'test', '-c', join(demo, 'playwright.config.ts')], {
  cwd: join(here, '..'),
  encoding: 'utf8',
  env: { ...process.env, FORCE_COLOR: '0', SENTRY_DSN: '', SENTRY_ORG: 'acme', SENTRY_STANDIN_LOG: log },
});
const output = `${run.stdout}\n${run.stderr}`;

const failures = [];
let checks = 0;
const check = (name, ok, detail = '') => {
  checks += 1;
  if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
};

let note = null;
let link = null;
try {
  const report = JSON.parse(readFileSync(join(demo, 'test-results/report.json'), 'utf8'));
  const specs = report.suites.flatMap((s) => s.specs);
  const passing = specs.find((s) => s.title.includes('Germany')).tests[0].results.at(-1);
  check(
    'the order that works passed and attached nothing',
    passing.status === 'passed' && passing.attachments.length === 0
  );
  const result = specs.find((s) => s.title.includes('India')).tests[0].results.at(-1);
  const attachment = (name) => result.attachments.find((a) => a.name === name);
  note = JSON.parse(readFileSync(attachment('testdino-sentry.json').path, 'utf8'));
  link = Buffer.from(attachment('sentry-errors').body, 'base64').toString('utf8');
} catch (error) {
  check('the failed test attached a note and a link', false, String(error));
}

const events = existsSync(log)
  ? readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  : [];
const backend = events.find((e) => e.platform === 'node');
const frontend = events.find((e) => e.platform === 'javascript');
const call = note?.calls.find((c) => c.path === '/api/checkout');
const recorded = new Set([...(note?.calls ?? []).map((c) => c.traceId), ...(note?.pageTraces ?? [])]);

check(
  'the Node SDK sent the real cause',
  backend?.type === 'TypeError' && backend?.function === 'calculateTax',
  JSON.stringify(events)
);
check(
  'the browser SDK sent the symptom',
  frontend?.message === 'Checkout failed: server answered 500',
  JSON.stringify(events)
);
check('only the failing order produced errors', events.length === 2, JSON.stringify(events));
check('the failed call was recorded', call?.method === 'POST' && call?.status === 500, JSON.stringify(note));
check(
  "the recorded call's trace id is the one on the backend error",
  Boolean(call) && call.traceId === backend?.traceId,
  `${call?.traceId} vs ${backend?.traceId}`
);
check(
  "the frontend error's trace id is among the recorded ones",
  Boolean(frontend?.traceId) && recorded.has(frontend.traceId),
  `${frontend?.traceId} not in ${[...recorded].join(',')}`
);
check(
  'the browser SDK envelope was read as a page trace',
  (note?.pageTraces ?? []).length > 0,
  JSON.stringify(note?.pageTraces)
);
check(
  'the link searches the recorded traces',
  Boolean(link) && [...recorded].every((id) => link.includes(id)),
  link ?? ''
);
check('the summary lists the failed call', output.includes('500  POST /api/checkout'));
check('no setup gap is reported for a correctly traced app', !output.includes('Setup gap'));

if (failures.length > 0) {
  console.error(output);
  console.error(`\nFAIL: ${failures.length} of ${checks} checks`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(
  `PASS: ${checks} checks against Sentry SDK ${JSON.parse(readFileSync(join(here, '../node_modules/@sentry/browser/package.json'), 'utf8')).version}`
);
