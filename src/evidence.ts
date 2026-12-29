import type { SentryCall, SentryNote } from './index.js';

// Control characters from a title or a page's error text would move the cursor or fake a link in the terminal.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

export function clean(text: string): string {
  return text.replace(CONTROL_CHARS, '');
}

// A note this version can't read (another format version, or a hand-edited file) shows as unreadable.
export function isNote(value: unknown): value is SentryNote {
  const n = value as Partial<SentryNote> | null;
  return typeof n === 'object' && n !== null && Array.isArray(n.calls) && Array.isArray(n.pageTraces);
}

export interface RecordedTest {
  title: string;
  /** What the last failed attempt recorded. Null when it could not be read. */
  note: SentryNote | null;
  link?: string;
  /** Failed, then passed on a retry. */
  flaky?: boolean;
  /** What the failed attempts before the last one recorded, oldest first. */
  earlierNotes?: SentryNote[];
  /** The spec file, as in the title. */
  file?: string;
  /** Playwright's errors for the last failed attempt. */
  error?: string;
  sentryOrg?: string;
  sentryUrl?: string;
}

/** The strongest thing a failed test saw. `others` counts the failed calls and page crashes besides it. */
export type Saw = { others: number } & (
  | { kind: 'server-error' | 'no-answer' | 'client-error'; call: SentryCall }
  | { kind: 'page-error'; pageError: string }
  | { kind: 'nothing' | 'no-traces' | 'unreadable' }
);

// Lower first: server errors, then page crashes, then client errors, then nothing seen.
export const RANK: Record<Saw['kind'], number> = {
  'server-error': 0,
  'page-error': 1,
  // Weaker than a 5xx: a request also gets no answer when the test ends or the page closes first.
  'no-answer': 2,
  'client-error': 3,
  nothing: 4,
  'no-traces': 4,
  unreadable: 5,
};

// The terminal table and the Markdown report both ask here, so they can't disagree about a test.
export function whatTestSaw(note: SentryNote | null): Saw {
  if (!note) return { kind: 'unreadable', others: 0 };
  const failed = note.calls.filter((c) => c.status === null || c.status >= 500);
  const pageErrors = note.pageErrors ?? [];
  const others = failed.length + pageErrors.length - 1;
  const serverError = failed.filter((c) => c.status !== null).at(-1);
  if (serverError) return { kind: 'server-error', call: serverError, others };
  const pageError = pageErrors.at(-1);
  if (pageError !== undefined) return { kind: 'page-error', pageError, others: pageErrors.length - 1 };
  const unanswered = failed.at(-1);
  if (unanswered) return { kind: 'no-answer', call: unanswered, others };
  const client = note.calls.filter((c) => c.status !== null && c.status >= 400).at(-1);
  if (client) return { kind: 'client-error', call: client, others: 0 };
  return { kind: note.calls.length + note.pageTraces.length > 0 ? 'nothing' : 'no-traces', others: 0 };
}
