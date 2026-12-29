import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FullConfig, FullResult, TestCase, TestResult } from '@playwright/test/reporter';
import { SENTRY_NOTE_NAME, type SentryNote } from '../../src/index.js';
import SentryReporter, {
  LINK_ATTACHMENT,
  NOTE_ATTACHMENT,
  formatSummary,
  supportsHyperlinks,
} from '../../src/reporter.js';

const T1 = 'cacb49bcc1564b0ea79085ce83ec6e93';
const T2 = '5f0e1c2d3b4a59687766554433221100';
const LINK = 'https://acme.sentry.io/issues/?query=trace%3A%5Bcacb49bcc1564b0ea79085ce83ec6e93%5D&statsPeriod=14d';
const note = (over: Partial<SentryNote> = {}): SentryNote => ({ v: 1, calls: [], pageTraces: [], ...over });

describe('formatSummary', () => {
  const rows = (text: string) => text.split('\n').filter((l) => /^ {2}│ [✘~] /.test(l));
  const lastCell = (row: string) => row.split('│').at(-2)!.trim();

  it('prints nothing when no failed test recorded', () => {
    expect(formatSummary([])).toBe('');
  });

  it('lists the server error a test saw, with its Sentry link numbered below the table', () => {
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
    expect(rows(text)).toEqual([
      expect.stringMatching(/✘ shop\.spec\.ts:12 › pays with card +│ 500 {2}POST \/api\/checkout +│ \[1\] +│$/),
    ]);
    expect(text).not.toContain('/api/cart');
    expect(text).toContain(`  [1] ${LINK}`);
    expect(text).not.toContain('Set sentryOrg');
  });

  // Bug caught: rows came in run order, so the few app errors were lost among tests that saw nothing.
  it('sorts rows by evidence: server error, page crash, client error, nothing seen', () => {
    const text = formatSummary([
      { title: 'nothing', note: note({ pageTraces: [T2] }) },
      { title: 'client', note: note({ calls: [{ traceId: T1, method: 'POST', path: '/api/orders', status: 401 }] }) },
      { title: 'crash', link: LINK, note: note({ pageErrors: ['TypeError: x is undefined'] }) },
      {
        title: 'server',
        link: LINK,
        note: note({ calls: [{ traceId: T1, method: 'GET', path: '/api/a', status: 502 }] }),
      },
    ]);
    expect(rows(text).map((r) => r.slice(6).split(' ')[0])).toEqual(['server', 'crash', 'client', 'nothing']);
    expect(text).toContain('Page error: TypeError: x is undefined');
    expect(text).toContain('401  POST /api/orders');
    expect(text).toContain('No server or page error');
    expect(rows(text).map(lastCell)).toEqual(['[1]', '[2]', '–', '–']);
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
    expect(text).toContain('no answer: the request got no response. The app may have hung, or the test ended first.');
  });

  // Bug caught: a request cut off when the test ended sat above real crashes, as if it were a server error.
  it('ranks a call with no answer below server errors and page crashes, and prefers the 5xx in a row', () => {
    const call = (path: string, status: number | null) => ({ traceId: T1, method: 'GET', path, status });
    const text = formatSummary(
      [
        { title: 'hung', link: LINK, note: note({ calls: [call('/api/slow', null)] }) },
        { title: 'crash', link: LINK, note: note({ pageTraces: [T2], pageErrors: ['TypeError: x'] }) },
        { title: 'mixed', link: LINK, note: note({ calls: [call('/api/cart', 500), call('/api/slow', null)] }) },
        { title: 'client', note: note({ calls: [call('/api/me', 401)] }) },
      ],
      { width: 100 }
    );
    expect(rows(text).map((r) => r.slice(6).split(' ')[0])).toEqual(['mixed', 'crash', 'hung', 'client']);
    expect(rows(text)[0]).toContain('500  GET /api/cart (+1 more)');
  });

  it('counts the other failed calls and page errors of a test', () => {
    const calls = Array.from({ length: 8 }, (_, i) => ({ traceId: T1, method: 'GET', path: `/api/${i}`, status: 500 }));
    const text = formatSummary([{ title: 't', link: LINK, note: note({ calls, pageErrors: ['Error: a'] }) }]);
    expect(text).toContain('500  GET /api/7 (+8 more)');
  });

  // Bug caught: long titles and links wrapped in the terminal and broke the table apart.
  it('fits each row in the terminal width, cutting long cells', () => {
    const title = `checkout.spec.ts:40 › ${'a very long describe block › '.repeat(6)}places an order`;
    const text = formatSummary(
      [
        {
          title,
          link: LINK,
          note: note({ calls: [{ traceId: T1, method: 'GET', path: `/api/${'x'.repeat(200)}`, status: 500 }] }),
        },
      ],
      { width: 100 }
    );
    for (const r of rows(text)) expect(r.length).toBeLessThanOrEqual(100);
    expect(rows(text)[0]).toContain('…');
    expect(rows(text)[0]).toMatch(/^ {2}│ ✘ checkout\.spec\.ts:40 › …[^│]*places an order │/);
  });

  // Bug caught: links sat in a list under the table, away from the test they belong to.
  it('puts a clickable link in the row on a terminal, and lists no URLs below', () => {
    const calls = [{ traceId: T1, method: 'POST', path: '/api/checkout', status: 500 }];
    const text = formatSummary(
      [
        { title: 'shop.spec.ts:12 › pays with card', link: LINK, note: note({ calls }) },
        { title: 'shop.spec.ts:30 › shows the logo', note: note({ pageTraces: [T2] }) },
      ],
      { width: 100, hyperlinks: true }
    );
    expect(rows(text)[0]).toContain(`\u001b]8;;${LINK}\u001b\\Open in Sentry\u001b]8;;\u001b\\`);
    expect(lastCell(rows(text)[1]!)).toBe('–');
    expect(text).not.toContain('[1]');
    // eslint-disable-next-line no-control-regex
    const visible = (l: string) => l.replace(/\u001b]8;;[^\u001b]*\u001b\\/g, '');
    for (const r of rows(text)) expect(visible(r).length).toBeLessThanOrEqual(100);
  });

  it('turns clickable links on only for an interactive terminal outside CI, unless forced', () => {
    expect(supportsHyperlinks({}, true)).toBe(true);
    expect(supportsHyperlinks({}, false)).toBe(false);
    expect(supportsHyperlinks({ CI: 'true' }, true)).toBe(false);
    expect(supportsHyperlinks({ TERM: 'dumb' }, true)).toBe(false);
    expect(supportsHyperlinks({ FORCE_HYPERLINK: '1', CI: 'true' }, false)).toBe(true);
    expect(supportsHyperlinks({ FORCE_HYPERLINK: '0' }, true)).toBe(false);
  });

  // Bug caught: without borders the columns ran together and the table was hard to read.
  it('draws the table with borders, every line the same width', () => {
    const text = formatSummary(
      [
        {
          title: 'a.spec.ts:1 › short',
          link: LINK,
          note: note({ calls: [{ traceId: T1, method: 'GET', path: '/x', status: 500 }] }),
        },
        { title: `b.spec.ts:2 › ${'long '.repeat(40)}`, note: note({ pageTraces: [T2] }) },
      ],
      { width: 100, hyperlinks: true }
    );
    // eslint-disable-next-line no-control-regex
    const visible = (l: string) => l.replace(/\u001b]8;;[^\u001b]*\u001b\\/g, '');
    const table = text
      .split('\n')
      .filter((l) => /^ {2}[┌│├└]/.test(l))
      .map(visible);
    expect(table[0]).toMatch(/^ {2}┌─+┬─+┬─+┐$/);
    expect(table[2]).toMatch(/^ {2}├─+┼─+┼─+┤$/);
    expect(table.at(-1)).toMatch(/^ {2}└─+┴─+┴─+┘$/);
    expect(new Set(table.map((l) => l.length)).size).toBe(1);
    expect(table[0]!.length).toBeLessThanOrEqual(100);
  });

  it('explains a link only when there is one, and no link only when nothing failed', () => {
    const quiet = formatSummary([{ title: 't', note: note({ pageTraces: [T2] }) }]);
    expect(quiet).not.toContain('A link means');
    expect(quiet).toContain('No link and no error seen');
    const linked = formatSummary([
      {
        title: 't',
        link: LINK,
        note: note({ calls: [{ traceId: T1, method: 'GET', path: '/a', status: 500 }] }),
      },
    ]);
    expect(linked).toContain('A link means the test saw a server error or a page crash');
    expect(linked).not.toContain('No link and no error seen');
    // A 500 with no link is missing sentryOrg, not "no error": the legend must not contradict the row.
    const unlinked500 = formatSummary([
      { title: 't', note: note({ calls: [{ traceId: T1, method: 'GET', path: '/a', status: 500 }] }) },
    ]);
    expect(unlinked500).not.toContain('No link and no error seen');
    expect(unlinked500).toContain('Set sentryOrg');
    const clientError = formatSummary([
      { title: 't', note: note({ calls: [{ traceId: T1, method: 'GET', path: '/a', status: 404 }] }) },
    ]);
    expect(clientError).not.toContain('No link and no error seen');
    expect(formatSummary([{ title: 't', note: null }])).not.toContain('No link and no error seen');
  });

  it('prints no control characters from a title or a page error, so the page cannot fake a link', () => {
    const evil = '\u001b]8;;https://evil.example/\u001b\\click\u001b]8;;\u001b\\';
    const text = formatSummary([
      { title: `t ${evil}`, note: note({ pageTraces: [T2], pageErrors: [`Error: ${evil}`] }) },
    ]);
    expect(text).not.toContain('\u001b');
  });

  it('asks for sentryOrg when a test saw an error but no link was attached', () => {
    const crash = formatSummary([{ title: 't', note: note({ pageTraces: [T2], pageErrors: ['Error: a'] }) }]);
    expect(crash).toContain('Set sentryOrg');
    const quiet = formatSummary([{ title: 't', note: note({ pageTraces: [T2] }) }]);
    expect(quiet).not.toContain('Set sentryOrg');
  });

  it('explains the setup gap once for the same untraced call seen by two tests', () => {
    const untraced = [{ method: 'GET', path: '/api/orders', status: 502 }];
    const text = formatSummary([
      { title: 'a', note: note({ untraced }) },
      { title: 'b', note: note({ untraced }) },
    ]);
    expect(text.match(/502 {2}GET \/api\/orders/g)).toHaveLength(1);
    expect(text).toContain('tracePropagationTargets');
    expect(text).toContain('No traced request (see the setup gap below)');
  });

  // Bug caught: every untraced call got the tracePropagationTargets advice, wrong for a page load and harmful for a third-party host.
  it("gives the right setup advice for a page load and for another company's service", () => {
    const text = formatSummary([{ title: 't', note: note({ untraced: [{ method: 'GET', path: '/', status: 500 }] }) }]);
    expect(text).toContain("A page load: make sure your server's Sentry SDK writes the sentry-trace meta tag");
    expect(text).toContain("Another company's service: nothing to fix");
    expect(text).not.toContain('Set sentryOrg');
  });

  // Bug caught: the advice blamed the app when the test's own request.newContext() client was simply not recorded.
  it('points at the app and at recordSentry when nothing at all was recorded', () => {
    const text = formatSummary([{ title: 't', note: note() }]);
    expect(text).toContain('check that Sentry with tracing runs in the app under test');
    expect(text).toContain('recordSentry()');
  });

  it('reports a recording that could not be read', () => {
    expect(formatSummary([{ title: 't', note: null }])).toContain('The recording could not be read');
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
  const begin = (reporter: SentryReporter, projects = 1) =>
    reporter.onBegin({ rootDir: '/repo/tests', projects: Array(projects).fill({}) } as unknown as FullConfig);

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
    expect(text).toMatch(/~ shop\.spec\.ts:12 › sometimes fails +│ 503 {2}GET \/api\/cart/);
    expect(text).toContain('~ flaky: failed, then passed on a retry');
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
    expect(log.mock.calls[0]![0]).toContain('The recording could not be read');
  });

  it('reads a note of the wrong shape as unreadable instead of crashing the summary', async () => {
    const path = join(dir, 'other-version.json');
    await writeFile(path, JSON.stringify({ v: 2 }));
    const reporter = new SentryReporter();
    begin(reporter);
    reporter.onTestEnd(
      testCase('1', 'odd'),
      result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path }])
    );
    await expect(reporter.onEnd()).resolves.toBeUndefined();
    expect(log.mock.calls[0]![0]).toContain('The recording could not be read');
  });

  it('names the project when the run has several, so each browser row can be told apart', async () => {
    const path = join(dir, 'note.json');
    await writeFile(path, JSON.stringify(note({ pageTraces: [T2] })));
    const attachments = result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path }]);
    const firefox = (id: string) =>
      ({ ...testCase(id, 'pays'), titlePath: () => ['', 'firefox', 'shop.spec.ts', 'pays'] }) as unknown as TestCase;

    const several = new SentryReporter();
    begin(several, 2);
    several.onTestEnd(firefox('1'), attachments);
    await several.onEnd();
    expect(log.mock.calls.at(-1)![0]).toContain('[firefox] shop.spec.ts:12 › pays');

    const one = new SentryReporter();
    begin(one, 1);
    one.onTestEnd(firefox('2'), attachments);
    await one.onEnd();
    expect(log.mock.calls.at(-1)![0]).not.toContain('[firefox]');
  });

  it('keeps a sibling folder whole when it only starts like rootDir', async () => {
    const path = join(dir, 'note.json');
    await writeFile(path, JSON.stringify(note({ pageTraces: [T2] })));
    const sibling = {
      ...testCase('1', 'pays'),
      location: { file: '/repo/tests-e2e/shop.spec.ts', line: 12, column: 1 },
    } as unknown as TestCase;
    const reporter = new SentryReporter();
    begin(reporter);
    reporter.onTestEnd(sibling, result([{ name: NOTE_ATTACHMENT, contentType: 'application/json', path }]));
    await reporter.onEnd();
    expect(log.mock.calls[0]![0]).toContain('/repo/tests-e2e/shop.spec.ts:12');
  });

  it('leaves the terminal to Playwright when it is the only reporter', () => {
    expect(new SentryReporter().printsToStdio()).toBe(false);
  });

  describe('Markdown report', () => {
    const start = (reporter: SentryReporter, over: object = {}) =>
      reporter.onBegin({
        rootDir: '/repo/tests',
        configFile: join(dir, 'playwright.config.ts'),
        projects: [{ outputDir: join(dir, 'test-results') }],
        ...over,
      } as unknown as FullConfig);
    const fail = async (reporter: SentryReporter, tc = testCase('1', 'pays'), file = 'n.json', trace = T1) => {
      const path = join(dir, file);
      await writeFile(
        path,
        JSON.stringify(note({ calls: [{ traceId: trace, method: 'POST', path: '/api/checkout', status: 500 }] }))
      );
      reporter.onTestEnd(tc, {
        status: 'failed',
        errors: [{ message: 'Expected "Order confirmed"' }],
        attachments: [{ name: NOTE_ATTACHMENT, contentType: 'application/json', path }],
      } as unknown as TestResult);
    };
    const withOrg = (tc: TestCase): TestCase =>
      Object.assign(tc, { parent: { project: () => ({ use: { sentryOrg: 'acme' } }) } });
    const defaultPath = () => join(dir, 'test-results', 'sentry-report.md');
    const printed = () => log.mock.calls.flat().join('\n');

    it("writes it to Playwright's output folder by default, with the config's org, and prints the path", async () => {
      const reporter = new SentryReporter();
      start(reporter);
      await fail(reporter, withOrg(testCase('1', 'pays')));
      await reporter.onEnd();
      const md = await readFile(defaultPath(), 'utf8');
      expect(md).toContain('`500 POST /api/checkout` (1 test)');
      expect(md).toContain('Expected "Order confirmed"');
      expect(md).toContain('sentry issue list acme/');
      expect(printed()).toContain('Report for your AI agent: ');
    });

    it("writes it to a path relative to the config file's folder", async () => {
      const reporter = new SentryReporter({ markdownReport: 'out/ai.md' });
      start(reporter);
      await fail(reporter);
      await reporter.onEnd();
      expect(existsSync(join(dir, 'out/ai.md'))).toBe(true);
      expect(existsSync(defaultPath())).toBe(false);
    });

    it('writes nothing when turned off', async () => {
      const reporter = new SentryReporter({ markdownReport: false });
      start(reporter);
      await fail(reporter);
      await reporter.onEnd();
      expect(existsSync(defaultPath())).toBe(false);
      expect(printed()).not.toContain('Report for your AI agent');
    });

    // Bug caught: an agent fixing yesterday's failures after today's run passed.
    it("removes an earlier run's report when the first test starts", async () => {
      await writeFile(join(dir, 'ai.md'), 'old');
      const reporter = new SentryReporter({ markdownReport: 'ai.md' });
      start(reporter);
      // `playwright test --list` gets this far, and runs nothing.
      expect(existsSync(join(dir, 'ai.md'))).toBe(true);
      reporter.onTestBegin();
      expect(existsSync(join(dir, 'ai.md'))).toBe(false);
      await reporter.onEnd();
      expect(existsSync(join(dir, 'ai.md'))).toBe(false);
    });

    it('says why it could not be written, and never throws', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      await writeFile(join(dir, 'file'), '');
      const reporter = new SentryReporter({ markdownReport: 'file/ai.md' });
      start(reporter);
      await fail(reporter);
      await expect(reporter.onEnd()).resolves.toBeUndefined();
      expect(error.mock.calls.flat().join()).toContain('Report not written');
      error.mockRestore();
    });

    // Bug caught: `playwright merge-reports` has no `use`, so the command lost its org.
    it.each([
      [LINK, 'https://acme.sentry.io/issues/'],
      [
        LINK.replace('acme.sentry.io', 'sentry.example.com/base/organizations/acme'),
        'https://sentry.example.com/base/organizations/acme/issues/',
      ],
    ])("takes the org from the test's own link: %s", async (link, expected) => {
      const reporter = new SentryReporter();
      start(reporter);
      const path = join(dir, 'n.json');
      await writeFile(path, JSON.stringify(note({ calls: [{ traceId: T1, method: 'GET', path: '/a', status: 500 }] })));
      reporter.onTestEnd(
        testCase('1', 'merged'),
        result([
          { name: NOTE_ATTACHMENT, contentType: 'application/json', path },
          { name: LINK_ATTACHMENT, contentType: 'text/uri-list', body: Buffer.from(link) },
        ])
      );
      await reporter.onEnd();
      const md = await readFile(defaultPath(), 'utf8');
      expect(md).toContain('sentry issue list acme/');
      expect(md).toContain(`Or open: <${expected}?query=`);
    });

    it('searches every attempt of a retried test', async () => {
      const reporter = new SentryReporter();
      start(reporter);
      const tc = testCase('1', 'retried');
      await fail(reporter, tc, 'a.json', T1);
      await fail(reporter, tc, 'b.json', T2);
      await reporter.onEnd();
      expect(await readFile(defaultPath(), 'utf8')).toContain(`trace:[${T1},${T2}]`);
    });

    // Bug caught: globalSetup failed, and the last run's report stayed at a custom path.
    it('removes an old report when the run failed before any test, but not after --list', async () => {
      const old = join(dir, 'ai.md');
      await writeFile(old, 'old');
      const reporter = new SentryReporter({ markdownReport: 'ai.md' });
      start(reporter);
      await reporter.onEnd({ status: 'passed' } as FullResult);
      expect(existsSync(old)).toBe(true);
      await reporter.onEnd({ status: 'failed' } as FullResult);
      expect(existsSync(old)).toBe(false);
    });

    it('leaves out a test Playwright stopped, and keeps every error of a failed one', async () => {
      const reporter = new SentryReporter();
      start(reporter);
      const path = join(dir, 'n.json');
      await writeFile(path, JSON.stringify(note({ pageTraces: [T1] })));
      const attachments = [{ name: NOTE_ATTACHMENT, contentType: 'application/json', path }];
      const errors = [{ message: 'Test timeout of 30000ms exceeded.' }, { message: "waiting for locator('#pay')" }];
      reporter.onTestEnd(testCase('1', 'slow'), { status: 'interrupted', attachments } as unknown as TestResult);
      reporter.onTestEnd(testCase('2', 'pays'), { status: 'timedOut', errors, attachments } as unknown as TestResult);
      await reporter.onEnd();
      const md = await readFile(defaultPath(), 'utf8');
      expect(md).toContain('1 failed test, in 1 group.');
      expect(md).toContain("waiting for locator('#pay')");
    });

    it('counts failed tests that recorded nothing, but not flaky ones', async () => {
      const reporter = new SentryReporter();
      start(reporter);
      await fail(reporter);
      const bare = { status: 'failed', errors: [], attachments: [] } as unknown as TestResult;
      const expected = { expectedStatus: 'passed' };
      reporter.onTestEnd(Object.assign(testCase('2', 'plain test'), expected), bare);
      reporter.onTestEnd(Object.assign(testCase('3', 'flaky', 'flaky'), expected), bare);
      await reporter.onEnd();
      expect(await readFile(defaultPath(), 'utf8')).toContain('1 more failed test is not in this file');
    });
  });
});
