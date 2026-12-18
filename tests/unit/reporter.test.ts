import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FullConfig, TestCase, TestResult } from '@playwright/test/reporter';
import { SENTRY_NOTE_NAME, type SentryNote } from '../../src/index.js';
import SentryReporter, { LINK_ATTACHMENT, NOTE_ATTACHMENT, formatSummary } from '../../src/reporter.js';

const T1 = 'cacb49bcc1564b0ea79085ce83ec6e93';
const T2 = '5f0e1c2d3b4a59687766554433221100';
const LINK = 'https://acme.sentry.io/issues/?query=trace%3A%5Bcacb49bcc1564b0ea79085ce83ec6e93%5D&statsPeriod=14d';
const note = (over: Partial<SentryNote> = {}): SentryNote => ({ v: 1, calls: [], pageTraces: [], ...over });

describe('formatSummary', () => {
  it('prints nothing when no failed test recorded', () => {
    expect(formatSummary([])).toBe('');
  });

  it('lists the server errors a test saw and its Sentry link', () => {
    const text = formatSummary([
      {
        title: 'shop.spec.ts:12 › pays with card',
        link: LINK,
        note: note({
          calls: [
            { traceId: T1, method: 'GET', path: '/api/cart', status: 200 },
            { traceId: T1, method: 'POST', path: '/api/checkout', status: 500 },
          ],
        }),
      },
    ]);
    expect(text).toContain('Sentry: 1 failed test recorded');
    expect(text).toContain('✘ shop.spec.ts:12 › pays with card');
    expect(text).toContain('500  POST /api/checkout');
    expect(text).not.toContain('/api/cart');
    expect(text).toContain(`Open in Sentry: ${LINK}`);
    expect(text).not.toContain('Set sentryOrg');
  });

  it('names a call that got no answer', () => {
    const text = formatSummary([
      {
        title: 't',
        link: LINK,
        note: note({ calls: [{ traceId: T1, method: 'GET', path: '/api/slow', status: null }] }),
      },
    ]);
    expect(text).toContain('no answer  GET /api/slow');
  });

  // Bug caught: "no server error" read as "Sentry has nothing", which the recorder cannot know.
  it('says no traced request failed, and still links, when only a page trace was seen', () => {
    const text = formatSummary([{ title: 't', link: LINK, note: note({ pageTraces: [T2] }) }]);
    expect(text).toContain('No traced request failed with a server error (1 trace).');
    expect(text).toContain('Open in Sentry:');
  });

  it('asks for sentryOrg when traces were recorded but no link was attached', () => {
    const text = formatSummary([{ title: 't', note: note({ pageTraces: [T2] }) }]);
    expect(text).toContain('Set sentryOrg');
  });

  it('explains the setup gap once for the same untraced call seen by two tests', () => {
    const untraced = [{ method: 'GET', path: '/api/orders', status: 502 }];
    const text = formatSummary([
      { title: 'a', note: note({ untraced }) },
      { title: 'b', note: note({ untraced }) },
    ]);
    expect(text.match(/502 {2}GET \/api\/orders/g)).toHaveLength(1);
    expect(text).toContain('tracePropagationTargets');
    expect(text).toContain('No request carried a Sentry trace (see the setup gap below).');
  });

  // Bug caught: every untraced call got the tracePropagationTargets advice, wrong for a page load and harmful for a third-party host.
  it("gives the right setup advice for a page load and for another company's service", () => {
    const text = formatSummary([{ title: 't', note: note({ untraced: [{ method: 'GET', path: '/', status: 500 }] }) }]);
    expect(text).toContain("A page load: make sure your server's Sentry SDK writes the sentry-trace meta tag");
    expect(text).toContain("Another company's service: nothing to fix");
    expect(text).not.toContain('Set sentryOrg');
  });

  it('points at the build when nothing at all was recorded', () => {
    const text = formatSummary([{ title: 't', note: note() }]);
    expect(text).toContain('Check that Sentry with tracing runs in the build under test.');
  });

  it('caps a long list and counts the rest', () => {
    const calls = Array.from({ length: 8 }, (_, i) => ({ traceId: T1, method: 'GET', path: `/api/${i}`, status: 500 }));
    const text = formatSummary([{ title: 't', link: LINK, note: note({ calls }) }]);
    expect(text).toContain('500  GET /api/7');
    expect(text).not.toContain('500  GET /api/2');
    expect(text).toContain('… and 3 more');
  });

  it('reports a recording that could not be read', () => {
    expect(formatSummary([{ title: 't', note: null }])).toContain('The recording could not be read.');
  });
});

describe('SentryReporter', () => {
  let dir: string;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pw-sentry-'));
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(async () => {
    log.mockRestore();
    await rm(dir, { recursive: true, force: true });
  });

  const testCase = (id: string, title: string, outcome = 'unexpected'): TestCase =>
    ({
      id,
      outcome: () => outcome,
      location: { file: '/repo/tests/shop.spec.ts', line: 12, column: 1 },
      titlePath: () => ['', 'chromium', 'shop.spec.ts', title],
    }) as unknown as TestCase;
  const result = (attachments: TestResult['attachments']): TestResult => ({ attachments }) as unknown as TestResult;
  const begin = (reporter: SentryReporter) => reporter.onBegin({ rootDir: '/repo/tests' } as unknown as FullConfig);

  it('uses the attachment name the fixture writes', () => {
    expect(NOTE_ATTACHMENT).toBe(SENTRY_NOTE_NAME);
  });

  it('reads each failed test note from disk and prints one summary', async () => {
    const path = join(dir, 'note.json');
    await writeFile(
      path,
      JSON.stringify(note({ calls: [{ traceId: T1, method: 'POST', path: '/api/checkout', status: 500 }] }))
    );
    const reporter = new SentryReporter();
    begin(reporter);
    reporter.onTestEnd(
      testCase('1', 'pays with card'),
      result([
        { name: NOTE_ATTACHMENT, contentType: 'application/json', path },
        { name: LINK_ATTACHMENT, contentType: 'text/uri-list', body: Buffer.from(LINK) },
      ])
    );
    reporter.onTestEnd(testCase('2', 'passes'), result([]));
    await reporter.onEnd();

    expect(log).toHaveBeenCalledTimes(1);
    const text = log.mock.calls[0]![0] as string;
    expect(text).toContain('✘ shop.spec.ts:12 › pays with card');
    expect(text).toContain('500  POST /api/checkout');
    expect(text).toContain(LINK);
  });

  it('stays silent when no test attached a note', async () => {
    const reporter = new SentryReporter();
    begin(reporter);
    reporter.onTestEnd(testCase('1', 'passes'), result([]));
    await reporter.onEnd();
    expect(log).not.toHaveBeenCalled();
  });

  it('keeps the last failed attempt of a retried test', async () => {
    const first = join(dir, 'a.json');
    const second = join(dir, 'b.json');
    await writeFile(
      first,
      JSON.stringify(note({ calls: [{ traceId: T1, method: 'GET', path: '/api/first', status: 500 }] }))
    );
    await writeFile(
      second,
      JSON.stringify(note({ calls: [{ traceId: T1, method: 'GET', path: '/api/second', status: 500 }] }))
    );
    const reporter = new SentryReporter();
    begin(reporter);
    const tc = testCase('1', 'retried');
    reporter.onTestEnd(tc, result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path: first }]));
    reporter.onTestEnd(tc, result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path: second }]));
    await reporter.onEnd();
    const text = log.mock.calls[0]![0] as string;
    expect(text).toContain('/api/second');
    expect(text).not.toContain('/api/first');
    expect(text).toContain('1 failed test recorded');
  });

  // Bug caught: a test that failed and then passed on retry was counted and marked as failed.
  it('labels a test that passed on retry as flaky, not failed', async () => {
    const path = join(dir, 'flaky.json');
    await writeFile(
      path,
      JSON.stringify(note({ calls: [{ traceId: T1, method: 'GET', path: '/api/cart', status: 503 }] }))
    );
    const reporter = new SentryReporter();
    begin(reporter);
    const tc = testCase('1', 'sometimes fails', 'flaky');
    reporter.onTestEnd(tc, result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path }]));
    reporter.onTestEnd(tc, result([]));
    await reporter.onEnd();
    const text = log.mock.calls[0]![0] as string;
    expect(text).toContain('Sentry: 1 flaky test recorded');
    expect(text).toContain('~ shop.spec.ts:12 › sometimes fails (flaky: passed on retry)');
    expect(text).not.toContain('failed test');
    expect(text).toContain('503  GET /api/cart');
  });

  it('counts failed and flaky tests apart', () => {
    const text = formatSummary([
      { title: 'a', note: note() },
      { title: 'b', note: note(), flaky: true },
    ]);
    expect(text).toContain('Sentry: 1 failed test and 1 flaky test recorded');
  });

  it('reports a note file that is missing instead of throwing', async () => {
    const reporter = new SentryReporter();
    begin(reporter);
    reporter.onTestEnd(
      testCase('1', 'gone'),
      result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path: join(dir, 'missing.json') }])
    );
    await expect(reporter.onEnd()).resolves.toBeUndefined();
    expect(log.mock.calls[0]![0]).toContain('The recording could not be read.');
  });

  it('leaves the terminal to Playwright when it is the only reporter', () => {
    expect(new SentryReporter().printsToStdio()).toBe(false);
  });
});
