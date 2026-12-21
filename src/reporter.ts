import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import type { FullConfig, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import type { SentryNote } from './index.js';

// Kept in step with SENTRY_NOTE_NAME in index.ts by a unit test. Not imported, so the reporter
// process never loads the fixture.
export const NOTE_ATTACHMENT = 'testdino-sentry.json';
export const LINK_ATTACHMENT = 'sentry-errors';

const MAX_LISTED = 5;
// Control characters from a title or a page's error text would move the cursor or fake a link in the terminal.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

function clean(text: string): string {
  return text.replace(CONTROL_CHARS, '');
}

// A note this version can't read (another format version, or a hand-edited file) shows as unreadable.
function isNote(value: unknown): value is SentryNote {
  const n = value as Partial<SentryNote> | null;
  return typeof n === 'object' && n !== null && Array.isArray(n.calls) && Array.isArray(n.pageTraces);
}

export interface RecordedTest {
  title: string;
  note: SentryNote | null;
  link?: string;
  /** Failed, then passed on a retry. */
  flaky?: boolean;
}

interface Pending {
  test: TestCase;
  title: string;
  notePath: string;
  link?: string;
}

function count(n: number, word: string): string {
  return `${n} ${word} ${n === 1 ? 'test' : 'tests'}`;
}

function line(status: number | null, method: string, path: string): string {
  return `${status ?? 'no answer'}  ${method} ${path}`;
}

function more(total: number): string[] {
  return total > MAX_LISTED ? [`… and ${total - MAX_LISTED} more`] : [];
}

function cut(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text.padEnd(width);
}

// A title's start names the file and its end names the test, so a long one loses its middle.
function cutMiddle(text: string, width: number): string {
  if (text.length <= width) return text.padEnd(width);
  // Keep the whole "file:line › " when it fits in 60% of the cell, so the line number is never cut.
  const sep = text.indexOf(' › ');
  const head = sep > 0 && sep + 3 <= (width - 1) * 0.6 ? sep + 3 : Math.ceil((width - 1) * 0.4);
  return `${text.slice(0, head)}…${text.slice(text.length - (width - 1 - head))}`;
}

interface Row {
  mark: string;
  title: string;
  saw: string;
  link?: string;
  // Lower first: server errors, then page crashes, then client errors, then nothing seen.
  rank: number;
}

function rowFor(t: RecordedTest): Row {
  const mark = t.flaky ? '~' : '✘';
  const base = { mark, title: clean(t.title), ...(t.link ? { link: t.link } : {}) };
  if (!t.note) return { ...base, saw: 'The recording could not be read', rank: 5 };
  const failed = t.note.calls.filter((c) => c.status === null || c.status >= 500);
  const pageErrors = t.note.pageErrors ?? [];
  const extra = (n: number) => (n > 0 ? ` (+${n} more)` : '');
  const more = extra(failed.length - 1 + pageErrors.length);
  const serverError = failed.filter((c) => c.status !== null).at(-1);
  if (serverError)
    return { ...base, saw: line(serverError.status, serverError.method, serverError.path) + more, rank: 0 };
  if (pageErrors.length > 0) {
    return { ...base, saw: `Page error: ${pageErrors.at(-1)}${extra(pageErrors.length - 1)}`, rank: 1 };
  }
  // Weaker than a 5xx: a request also gets no answer when the test ends or the page closes first.
  const unanswered = failed.at(-1);
  if (unanswered) return { ...base, saw: line(null, unanswered.method, unanswered.path) + more, rank: 2 };
  const client = t.note.calls.filter((c) => c.status !== null && c.status >= 400).at(-1);
  if (client) return { ...base, saw: line(client.status, client.method, client.path), rank: 3 };
  const traces = t.note.calls.length + t.note.pageTraces.length;
  if (traces > 0) return { ...base, saw: 'No server or page error', rank: 4 };
  return {
    ...base,
    saw: (t.note.untraced ?? []).length > 0 ? 'No traced request (see the setup gap below)' : 'No traced requests',
    rank: 4,
  };
}

/**
 * Words what the failed tests recorded, as a table sorted by evidence. It reports what the tests saw, not what
 * Sentry holds: a test gets a link only when it saw a server error or a page crash.
 */
export interface SummaryOptions {
  /** Terminal columns; rows are cut to fit. */
  width?: number;
  /** Put a clickable "Open in Sentry" in each row (OSC 8) instead of listing the URLs under the table. */
  hyperlinks?: boolean;
}

// OSC 8: the terminal shows the text and opens the URL on click. A terminal without support shows the text only.
function hyperlink(url: string, text: string): string {
  return `\u001b]8;;${url}\u001b\\${text}\u001b]8;;\u001b\\`;
}

/** Clickable links only on an interactive terminal: CI logs and files show the escape codes instead. FORCE_HYPERLINK overrides. */
export function supportsHyperlinks(
  env: NodeJS.ProcessEnv = process.env,
  isTTY = Boolean(process.stdout.isTTY)
): boolean {
  if (env.FORCE_HYPERLINK !== undefined) return env.FORCE_HYPERLINK !== '0' && env.FORCE_HYPERLINK !== 'false';
  return isTTY && !env.CI && env.TERM !== 'dumb';
}

export function formatSummary(tests: RecordedTest[], { width = 120, hyperlinks = false }: SummaryOptions = {}): string {
  if (tests.length === 0) return '';
  const flaky = tests.filter((t) => t.flaky).length;
  const failed = tests.length - flaky;
  const counts = [failed > 0 ? count(failed, 'failed') : '', flaky > 0 ? count(flaky, 'flaky') : ''].filter(Boolean);
  const out: string[] = ['', `Sentry: ${counts.join(' and ')} recorded`, ''];

  const rows = tests.map(rowFor).sort((a, b) => a.rank - b.rank);
  const links: string[] = [];
  const OPEN = 'Open in Sentry';
  // What each Sentry cell shows; its width is the visible text, since escape codes take no columns.
  const refs = rows.map((r) => (!r.link ? '–' : hyperlinks ? OPEN : `[${links.push(r.link)}]`));
  const cell = (i: number) => (hyperlinks && rows[i]!.link ? hyperlink(rows[i]!.link!, OPEN) : refs[i]);

  const refWidth = Math.max('Sentry'.length, ...refs.map((r) => r.length));
  // Indent 2, 4 borders, 1 space each side of 3 cells, and the 2-column status mark.
  const space = Math.max(width, 80) - 2 - 4 - 6 - 2 - refWidth;
  const longestSaw = Math.max('What the test saw'.length, ...rows.map((r) => r.saw.length));
  const longestTitle = Math.max('Test'.length, ...rows.map((r) => r.title.length));
  const titleWidth = Math.min(longestTitle, space - Math.min(longestSaw, Math.floor(space * 0.45)));
  const sawWidth = Math.min(longestSaw, space - titleWidth);
  const border = (left: string, mid: string, right: string) =>
    `  ${left}${'─'.repeat(titleWidth + 4)}${mid}${'─'.repeat(sawWidth + 2)}${mid}${'─'.repeat(refWidth + 2)}${right}`;

  out.push(border('┌', '┬', '┐'));
  out.push(`  │   ${cut('Test', titleWidth)} │ ${cut('What the test saw', sawWidth)} │ ${cut('Sentry', refWidth)} │`);
  out.push(border('├', '┼', '┤'));
  rows.forEach((r, i) => {
    // Padded by the visible text: a link's escape codes take no columns.
    const ref = `${cell(i)}${' '.repeat(refWidth - refs[i]!.length)}`;
    out.push(`  │ ${r.mark} ${cutMiddle(r.title, titleWidth)} │ ${cut(clean(r.saw), sawWidth)} │ ${ref} │`);
  });
  out.push(border('└', '┴', '┘'));
  if (flaky > 0) out.push('', '  ~ flaky: failed, then passed on a retry. The row shows what the failed attempt saw.');
  if (rows.some((r) => r.rank === 2)) {
    out.push('', '  no answer: the request got no response. The app may have hung, or the test ended first.');
  }
  if (links.length > 0) {
    out.push('');
    links.forEach((link, i) => out.push(`  [${i + 1}] ${link}`));
  }

  const legend: string[] = [];
  if (rows.some((r) => r.link)) {
    legend.push('  A link means the test saw a server error or a page crash: open it to see the app error in Sentry.');
  }
  // Only true of rows that saw nothing: a 4xx or an unreadable recording is not "no error", and a 500 with no link
  // is missing sentryOrg, said below.
  if (rows.some((r) => r.rank === 4)) {
    legend.push("  No link and no error seen: check the test, or the page's content.");
  }
  if (legend.length > 0) out.push('', ...legend);

  const untraced = new Map<string, string>();
  for (const t of tests)
    for (const u of t.note?.untraced ?? []) untraced.set(`${u.method} ${u.path}`, line(u.status, u.method, u.path));
  if (rows.some((r) => r.saw === 'No traced requests')) {
    out.push(
      '',
      '  No traced requests: check that Sentry with tracing runs in the app under test. An API client made',
      '  with request.newContext() is recorded only when wrapped in recordSentry().'
    );
  }

  if (untraced.size > 0) {
    const lines = [...untraced.values()];
    out.push(
      '',
      '  Setup gap: these calls failed with a server error but carried no valid sentry-trace header,',
      '  so Sentry cannot be asked about them:'
    );
    for (const l of lines.slice(0, MAX_LISTED)) out.push(`      ${l}`);
    out.push(...more(lines.length).map((m) => `      ${m}`));
    // The note holds no host or request type, so the advice covers each kind of call the list can hold.
    out.push(
      '  To fix, depending on the call:',
      "  - Your app's own API: add its address to tracePropagationTargets in your Sentry browser SDK,",
      '    and allow the sentry-trace and baggage headers in its CORS settings.',
      "  - A page load: make sure your server's Sentry SDK writes the sentry-trace meta tag into the page.",
      '  - A call from an API test: add its host to sentryTraceTargets.',
      "  - Another company's service: nothing to fix. Don't send Sentry headers to hosts you don't own."
    );
  }
  if (!rows.some((r) => r.link) && rows.some((r) => r.rank <= 2)) {
    out.push('', "  Set sentryOrg in your Playwright config's `use` to get a link to each test's Sentry errors.");
  }
  out.push('');
  return out.join('\n');
}

/**
 * Prints, after the run, which requests each failed test saw fail and a link to its Sentry errors.
 * Add it next to your usual reporter: `reporter: [['list'], ['@testdino/playwright-sentry/reporter']]`.
 */
export default class SentryReporter implements Reporter {
  private readonly pending = new Map<string, Pending>();
  private rootDir = '';
  private projects = 0;

  onBegin(config: FullConfig): void {
    this.rootDir = config.rootDir;
    this.projects = config.projects.length;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const note = result.attachments.find((a) => a.name === NOTE_ATTACHMENT && a.path);
    if (!note?.path) {
      // A retry that passed makes the test flaky: keep the failed attempt's recording, and onEnd labels it flaky.
      return;
    }
    const link = result.attachments.find((a) => a.name === LINK_ATTACHMENT)?.body?.toString('utf8');
    const inRoot = relative(this.rootDir, test.location.file);
    const file = inRoot && !inRoot.startsWith('..') ? inRoot : test.location.file;
    // With several projects (chromium, firefox), the same test fails once per project: name it, as Playwright does.
    const project = this.projects > 1 ? test.titlePath()[1] : '';
    const title = `${project ? `[${project}] ` : ''}${file}:${test.location.line} › ${test.titlePath().slice(3).join(' › ')}`;
    // The last failed attempt wins: it is the one the run's result rests on.
    this.pending.set(test.id, { test, title, notePath: note.path, ...(link ? { link } : {}) });
  }

  async onEnd(): Promise<void> {
    const tests: RecordedTest[] = [];
    for (const p of this.pending.values()) {
      let note: SentryNote | null = null;
      try {
        const parsed: unknown = JSON.parse(await readFile(p.notePath, 'utf8'));
        if (isNote(parsed)) note = parsed;
      } catch {
        // Reported as unreadable.
      }
      tests.push({
        title: p.title,
        note,
        ...(p.link ? { link: p.link } : {}),
        ...(p.test.outcome() === 'flaky' ? { flaky: true } : {}),
      });
    }
    try {
      const summary = formatSummary(tests, { width: process.stdout.columns || 120, hyperlinks: supportsHyperlinks() });
      if (summary) console.log(summary);
    } catch (error) {
      // A summary is a help, never a reason to fail the run.
      console.error(
        `[playwright-sentry] Summary not printed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  printsToStdio(): boolean {
    // Leaves Playwright's own terminal reporter on when this is the only reporter listed.
    return false;
  }
}
