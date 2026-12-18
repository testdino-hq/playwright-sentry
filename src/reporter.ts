import { readFile } from 'node:fs/promises';
import type { FullConfig, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import type { SentryNote } from './index.js';

// Kept in step with SENTRY_NOTE_NAME in index.ts by a unit test. Not imported, so the reporter
// process never loads the fixture.
export const NOTE_ATTACHMENT = 'testdino-sentry.json';
export const LINK_ATTACHMENT = 'sentry-errors';

const MAX_LISTED = 5;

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

/**
 * Words what the failed tests recorded. It reports what the tests saw, not what Sentry holds:
 * follow the link to see whether Sentry has an error for those requests.
 */
export function formatSummary(tests: RecordedTest[]): string {
  if (tests.length === 0) return '';
  const flaky = tests.filter((t) => t.flaky).length;
  const failed = tests.length - flaky;
  const counts = [failed > 0 ? count(failed, 'failed') : '', flaky > 0 ? count(flaky, 'flaky') : ''].filter(Boolean);
  const out: string[] = ['', `Sentry: ${counts.join(' and ')} recorded`];
  const untraced = new Map<string, string>();
  let anyLink = false;
  let anyTrace = false;

  for (const t of tests) {
    out.push(t.flaky ? `  ~ ${t.title} (flaky: passed on retry)` : `  ✘ ${t.title}`);
    if (!t.note) {
      out.push('      The recording could not be read.');
      continue;
    }
    const failed = t.note.calls.filter((c) => c.status !== null && c.status >= 500);
    const unanswered = t.note.calls.filter((c) => c.status === null);
    const traces = new Set([...t.note.calls.map((c) => c.traceId), ...t.note.pageTraces]).size;
    for (const u of t.note.untraced ?? []) untraced.set(`${u.method} ${u.path}`, line(u.status, u.method, u.path));
    if (traces > 0) anyTrace = true;

    for (const c of failed.slice(-MAX_LISTED)) out.push(`      ${line(c.status, c.method, c.path)}`);
    out.push(...more(failed.length).map((m) => `      ${m}`));
    for (const c of unanswered.slice(-MAX_LISTED)) out.push(`      ${line(null, c.method, c.path)}`);
    out.push(...more(unanswered.length).map((m) => `      ${m}`));

    if (traces === 0) {
      out.push(
        (t.note.untraced ?? []).length > 0
          ? '      No request carried a Sentry trace (see the setup gap below).'
          : '      No request carried a Sentry trace. Check that Sentry with tracing runs in the build under test.'
      );
    } else if (failed.length === 0 && unanswered.length === 0) {
      out.push(`      No traced request failed with a server error (${traces} ${traces === 1 ? 'trace' : 'traces'}).`);
    }
    if (t.link) {
      anyLink = true;
      out.push(`      Open in Sentry: ${t.link}`);
    }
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
  if (anyTrace && !anyLink) {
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

  onBegin(config: FullConfig): void {
    this.rootDir = config.rootDir;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const note = result.attachments.find((a) => a.name === NOTE_ATTACHMENT && a.path);
    if (!note?.path) {
      // A retry that passed makes the test flaky: keep the failed attempt's recording, and onEnd labels it flaky.
      return;
    }
    const link = result.attachments.find((a) => a.name === LINK_ATTACHMENT)?.body?.toString('utf8');
    const file = test.location.file.startsWith(this.rootDir)
      ? test.location.file.slice(this.rootDir.length).replace(/^[\\/]/, '')
      : test.location.file;
    const title = `${file}:${test.location.line} › ${test.titlePath().slice(3).join(' › ')}`;
    // The last failed attempt wins: it is the one the run's result rests on.
    this.pending.set(test.id, { test, title, notePath: note.path, ...(link ? { link } : {}) });
  }

  async onEnd(): Promise<void> {
    const tests: RecordedTest[] = [];
    for (const p of this.pending.values()) {
      let note: SentryNote | null = null;
      try {
        note = JSON.parse(await readFile(p.notePath, 'utf8')) as SentryNote;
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
    const summary = formatSummary(tests);
    if (summary) console.log(summary);
  }

  printsToStdio(): boolean {
    // Leaves Playwright's own terminal reporter on when this is the only reporter listed.
    return false;
  }
}
