import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type ConsoleMessage,
  type Request,
  type Response,
  type TestInfo,
  type WebError,
} from '@playwright/test';

export const SENTRY_NOTE_NAME = 'testdino-sentry.json';
export const MAX_RECORDED_CALLS = 1000;
export const MAX_PAGE_TRACES = 100;
// Limits of the note format (schema/testdino-sentry.v1.schema.json). A reader may drop a note past any of them.
export const MAX_NOTE_BYTES = 256 * 1024;
export const MAX_PATH_LENGTH = 512;
export const MAX_UNTRACED = 20;
export const MAX_PAGE_ERRORS = 10;
export const MAX_PAGE_ERROR_LENGTH = 200;
const MAX_LINK_TRACES = 20;
// An envelope's header line is a few hundred bytes; decoding only this much keeps large uploads cheap.
const ENVELOPE_HEADER_BYTES = 4096;
// The sentry-trace meta tag sits in <head>.
const HTML_HEAD_BYTES = 64 * 1024;
const SETTLE_MS = 2000;

const SENTRY_TRACE = /^([0-9a-f]{32})-[0-9a-f]{16}(?:-[01])?$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SENTRY_META = /<meta\s+name=["']sentry-trace["']\s+content=["']([^"']+)["']/i;
const SENTRY_META_REVERSED = /<meta\s+content=["']([^"']+)["']\s+name=["']sentry-trace["']/i;
const ORG_SLUG = /^[a-z0-9][a-z0-9_-]*$/i;
const UNTRACED_TYPES = new Set(['fetch', 'xhr', 'document']);
// An app that catches its own crash (a React error boundary) logs it with console.error instead of throwing it.
const LOGGED_EXCEPTION = /^(?:Uncaught\s+)?(?:[A-Z][A-Za-z0-9]*)?(?:Error|Exception)(?=:\s|\n|$)/;
// React 19 logs a format string first ("%o\n\n%s…"), so later in the text only an error with a stack counts:
// an app's own "Payment Error: card declined" has none.
const LOGGED_WITH_STACK = /(?:^|\s)((?:Uncaught\s+)?(?:[A-Z][A-Za-z0-9]*)?(?:Error|Exception))(?::\s[^\n]*)?\n\s+at /;
// Control characters, so a page's error text can't move the cursor or fake a link in the terminal.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

function isDebugEnabled(): boolean {
  const flag = process.env.PLAYWRIGHT_SENTRY_DEBUG ?? process.env.TESTDINO_DEBUG;
  return flag === 'true' || flag === '1';
}

export interface SentryCall {
  traceId: string;
  method: string;
  path: string;
  status: number | null;
}

// A 5xx call that carried no valid sentry-trace header: Sentry can't be asked about it, so it shows a setup gap.
export interface UntracedCall {
  method: string;
  path: string;
  status: number;
}

export interface SentryNote {
  v: 1;
  calls: SentryCall[];
  // Trace ids the app's own Sentry SDK reported from the page, so an error on a page that made no API call can still be matched.
  pageTraces: string[];
  untraced?: UntracedCall[];
  // First line of each crash the page threw or logged, so the reporter can tell a frontend crash from a test problem.
  pageErrors?: string[];
}

/** Where `request` calls get a sentry-trace header: a URL prefix or origin, or a pattern tested against the full URL. */
export type SentryTraceTargets = (string | RegExp)[];

export function parseSentryTrace(header: string | undefined): string | null {
  return header ? (SENTRY_TRACE.exec(header.trim())?.[1] ?? null) : null;
}

// Only the path is kept: query strings and bodies can carry personal data.
function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname.slice(0, MAX_PATH_LENGTH);
  } catch {
    return null;
  }
}

// An envelope is known by its header line, not its URL, so a `tunnel` route is read too. Only the trace id is kept.
export function envelopeTraceId(request: Request): string | null {
  if (request.method() !== 'POST') return null;
  let head: string;
  try {
    const body = request.postDataBuffer();
    if (!body || body[0] !== 0x7b) return null;
    head = body.subarray(0, ENVELOPE_HEADER_BYTES).toString('utf8').split('\n', 1)[0] ?? '';
  } catch {
    return null;
  }
  try {
    const header = JSON.parse(head) as { trace?: { trace_id?: unknown }; sdk?: unknown; sent_at?: unknown };
    if (header.sdk === undefined && header.sent_at === undefined) return null;
    const traceId = header.trace?.trace_id;
    return typeof traceId === 'string' && TRACE_ID.test(traceId) ? traceId : null;
  } catch {
    return null;
  }
}

// A server-rendered page's Sentry SDK writes its trace into the HTML; the browser sends no header for a page load.
export function metaTraceId(html: string): string | null {
  const match = SENTRY_META.exec(html) ?? SENTRY_META_REVERSED.exec(html);
  return match ? parseSentryTrace(match[1]) : null;
}

type RecordingContext = Pick<BrowserContext, 'on' | 'off'>;

// Only the first line: the rest is a stack trace, and a message can carry personal data.
function firstLine(message: string): string {
  return (message.split('\n', 1)[0] ?? '').replace(CONTROL_CHARS, '').trim().slice(0, MAX_PAGE_ERROR_LENGTH);
}

// The note's schema allows upper-case methods only; fetch() leaves a custom method such as 'patch' as written.
function methodOf(request: Request): string {
  return request.method().toUpperCase();
}

// A failed or unanswered call is what the link is for, so the caps drop answered calls first.
function isFailed(call: SentryCall): boolean {
  return call.status === null || call.status >= 500;
}

export class SentryCallRecorder {
  private readonly calls: SentryCall[] = [];
  private readonly pageTraces = new Set<string>();
  private readonly untraced: UntracedCall[] = [];
  private readonly pageErrors = new Set<string>();
  private readonly byRequest = new WeakMap<Request, SentryCall>();
  private readonly watched = new Set<RecordingContext>();
  private readonly pending = new Set<Promise<void>>();

  onRequest = (request: Request): void => {
    const pageTrace = envelopeTraceId(request);
    if (pageTrace) {
      // Keep the newest: the crash that failed the test is usually among the last sent.
      this.pageTraces.delete(pageTrace);
      this.pageTraces.add(pageTrace);
      if (this.pageTraces.size > MAX_PAGE_TRACES) this.pageTraces.delete(this.pageTraces.values().next().value!);
      return;
    }
    const traceId = parseSentryTrace(request.headers()['sentry-trace']);
    const path = traceId ? pathOf(request.url()) : null;
    if (!traceId || !path) return;
    const method = methodOf(request);
    const call: SentryCall = { traceId, method, path, status: null };
    this.recordCall(call);
    this.byRequest.set(request, call);
  };

  onResponse = (response: Response): void => {
    const request = response.request();
    const call = this.byRequest.get(request);
    if (call) {
      call.status = response.status();
      return;
    }
    const status = response.status();
    // A header that doesn't parse gives Sentry nothing to search for, the same as no header.
    if (
      status < 500 ||
      !UNTRACED_TYPES.has(request.resourceType()) ||
      parseSentryTrace(request.headers()['sentry-trace'])
    )
      return;
    const path = pathOf(request.url());
    if (!path || envelopeTraceId(request)) return;
    const method = methodOf(request);
    if (request.resourceType() === 'document') {
      this.track(this.readPageTrace(response, method, path, status));
    } else {
      this.recordUntraced({ method, path, status });
    }
  };

  onWebError = (error: WebError): void => {
    const { name, message } = error.error();
    this.recordPageError(name && !message.startsWith(name) ? `${name}: ${message}` : message);
  };

  onConsole = (message: ConsoleMessage): void => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (LOGGED_EXCEPTION.test(text)) return this.recordPageError(text);
    const match = LOGGED_WITH_STACK.exec(text);
    if (match) this.recordPageError(text.slice(match.index + match[0].indexOf(match[1]!)));
  };

  recordPageError(message: string): void {
    const line = firstLine(message);
    if (!line) return;
    // Keep the newest: the crash that failed the test is usually among the last.
    this.pageErrors.delete(line);
    this.pageErrors.add(line);
    if (this.pageErrors.size > MAX_PAGE_ERRORS) this.pageErrors.delete(this.pageErrors.values().next().value!);
  }

  recordCall(call: SentryCall): void {
    this.calls.push(call);
    if (this.calls.length > MAX_RECORDED_CALLS) {
      const answered = this.calls.findIndex((c) => !isFailed(c));
      this.calls.splice(answered === -1 ? 0 : answered, 1);
    }
  }

  recordUntraced(call: UntracedCall): void {
    this.untraced.push(call);
    if (this.untraced.length > MAX_UNTRACED) this.untraced.shift();
  }

  private async readPageTrace(response: Response, method: string, path: string, status: number): Promise<void> {
    let traceId: string | null = null;
    try {
      traceId = metaTraceId((await response.body()).subarray(0, HTML_HEAD_BYTES).toString('utf8'));
    } catch {
      // The page closed before its body was read; it still failed with no trace to ask about.
    }
    if (traceId) this.recordCall({ traceId, method, path, status });
    else this.recordUntraced({ method, path, status });
  }

  private track(work: Promise<void>): void {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
  }

  /** Waits for page bodies still being read, at most SETTLE_MS, so a slow body never holds the test. */
  async settle(): Promise<void> {
    if (this.pending.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...this.pending]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, SETTLE_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  watch(context: RecordingContext): void {
    if (this.watched.has(context)) return;
    context.on('request', this.onRequest);
    context.on('response', this.onResponse);
    context.on('weberror', this.onWebError);
    context.on('console', this.onConsole);
    this.watched.add(context);
  }

  stop(): void {
    for (const c of this.watched) {
      c.off('request', this.onRequest);
      c.off('response', this.onResponse);
      c.off('weberror', this.onWebError);
      c.off('console', this.onConsole);
    }
    this.watched.clear();
  }

  note(): SentryNote {
    const note: SentryNote = {
      v: 1,
      calls: [...this.calls],
      pageTraces: [...this.pageTraces],
      ...(this.untraced.length > 0 ? { untraced: [...this.untraced] } : {}),
      ...(this.pageErrors.size > 0 ? { pageErrors: [...this.pageErrors] } : {}),
    };
    while (note.calls.length > 0 && Buffer.byteLength(JSON.stringify(note)) > MAX_NOTE_BYTES) {
      let drop = Math.ceil(note.calls.length / 10);
      const answered = note.calls.filter((c) => !isFailed(c) && drop-- > 0);
      note.calls = answered.length > 0 ? note.calls.filter((c) => !answered.includes(c)) : note.calls.slice(drop);
    }
    return note;
  }
}

/** The organization slug from `acme`, `acme.sentry.io` or `https://acme.sentry.io/`, or null when it is none of these. */
export function orgSlug(org: string): string | null {
  const slug = org
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.sentry\.io$/i, '');
  return ORG_SLUG.test(slug) ? slug : null;
}

let warnedOrg: string | null = null;

// Once per worker: without it a mistyped org gives no links and no reason why.
function warnBadOrg(org: string): void {
  if (warnedOrg === org) return;
  warnedOrg = org;
  console.warn(
    `[playwright-sentry] sentryOrg "${org}" is not a Sentry organization slug, so failed tests get no Sentry link. ` +
      'Use the "acme" in acme.sentry.io.'
  );
}

export function sentrySearchUrl(org: string, traceIds: string[], sentryUrl?: string): string | null {
  const slug = orgSlug(org);
  if (!slug || traceIds.length === 0) return null;
  org = slug;
  // The newest ids only: a query of hundreds of ids makes a URL too long to open.
  const query = encodeURIComponent(`trace:[${traceIds.slice(-MAX_LINK_TRACES).join(',')}]`);
  if (!sentryUrl) return `https://${org}.sentry.io/issues/?query=${query}&statsPeriod=14d`;
  let host: URL;
  try {
    host = new URL(sentryUrl);
  } catch {
    return null;
  }
  if (host.protocol !== 'https:' && host.protocol !== 'http:') return null;
  return `${host.origin}${host.pathname.replace(/\/+$/, '')}/organizations/${org}/issues/?query=${query}&statsPeriod=14d`;
}

// Path attachment, not body: the reporter uploads only attachments that have a file path.
export async function attachSentryNote(
  testInfo: TestInfo,
  note: SentryNote,
  sentryOrg?: string,
  sentryUrl?: string
): Promise<void> {
  const path = testInfo.outputPath(SENTRY_NOTE_NAME);
  await writeFile(path, JSON.stringify(note));
  await testInfo.attach(SENTRY_NOTE_NAME, { path, contentType: 'application/json' });

  // A link with nothing behind it reads as a broken tool, so link only when a call failed or the page crashed.
  const failed = new Set(note.calls.filter((c) => c.status === null || c.status >= 500).map((c) => c.traceId));
  if (failed.size === 0 && (note.pageErrors ?? []).length === 0) return;
  // The link keeps only the newest ids, so failed calls' ids go last and are never the ones cut.
  const others = [...note.calls.map((c) => c.traceId), ...note.pageTraces].filter((id) => !failed.has(id));
  const traceIds = [...new Set(others), ...failed];
  if (sentryOrg && !orgSlug(sentryOrg)) warnBadOrg(sentryOrg);
  const link = sentryOrg ? sentrySearchUrl(sentryOrg, traceIds, sentryUrl) : null;
  if (link) await testInfo.attach('sentry-errors', { body: link, contentType: 'text/uri-list' });
}

// A worker runs one test at a time, so the worker's browser hands new contexts to the running test's recorder.
let active: SentryCallRecorder | null = null;
// Contexts made outside a running test (beforeAll, worker fixtures, persistent, CDP, Electron), watched in every test until they close.
const optedIn = new Set<BrowserContext>();

function optIn(context: BrowserContext): void {
  if (optedIn.has(context)) return;
  optedIn.add(context);
  context.on('close', () => optedIn.delete(context));
}

// Auto fixture with no browser dependency, so API-only tests launch nothing. Playwright tears auto fixtures
// down last, after the contexts close, so envelopes the SDK flushes on unload are still recorded.
export async function recordTest(
  { sentryOrg, sentryUrl }: { sentryOrg: string | undefined; sentryUrl?: string | undefined },
  use: () => Promise<void>,
  testInfo: TestInfo
): Promise<void> {
  const recorder = new SentryCallRecorder();
  active = recorder;
  for (const context of optedIn) recorder.watch(context);
  try {
    await use();
  } finally {
    await recorder.settle();
    active = null;
    recorder.stop();
  }
  if (testInfo.status === testInfo.expectedStatus) return;

  try {
    await attachSentryNote(testInfo, recorder.note(), sentryOrg, sentryUrl);
  } catch (error) {
    // Never fail a test because of the recording.
    if (isDebugEnabled()) {
      console.debug(
        `[playwright-sentry] Sentry note not attached for "${testInfo.title}": ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

// Suites often open their own context per user (storageState); browser.newPage goes through newContext too.
export async function watchNewContexts(
  { browser }: { browser: Browser },
  use: (browser: Browser) => Promise<void>
): Promise<void> {
  const original = browser.newContext;
  browser.newContext = async (...args: Parameters<Browser['newContext']>) => {
    const created = await original.apply(browser, args);
    // A page shared from beforeAll is made while no test runs; every test that uses it must still be recorded.
    if (active) active.watch(created);
    else optIn(created);
    return created;
  };
  try {
    await use(browser);
  } finally {
    browser.newContext = original;
  }
}

export async function watchContext(
  { context }: { context: BrowserContext },
  use: (context: BrowserContext) => Promise<void>
): Promise<void> {
  active?.watch(context);
  await use(context);
}

const API_METHODS: Record<string, string | null> = {
  fetch: null,
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
  head: 'HEAD',
};

type ApiOptions = { headers?: Record<string, string>; method?: string } | undefined;

function resolveUrl(url: string, baseURL?: string): URL | null {
  try {
    return new URL(url, baseURL);
  } catch {
    return null;
  }
}

// Stands in for a request context's baseURL, which Playwright doesn't expose: a relative call still has a path,
// and a catch-all target still traces it. No string target matches this host.
const UNKNOWN_BASE = 'http://base-url.invalid';

// A string matches by parsed parts, never by text: https://api.example.com matches neither api.example.com.evil.net
// nor https://api.example.com:x@evil.net. With no port it matches any port; with a path, that path and below.
function matchesTarget(url: URL, target: string): boolean {
  const t = resolveUrl(target);
  if (!t || t.protocol !== url.protocol || t.hostname !== url.hostname) return false;
  if (t.port && t.port !== url.port) return false;
  const path = t.pathname;
  return path === '/' || url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : `${path}/`);
}

function isTarget(url: URL, targets: SentryTraceTargets): boolean {
  // search, not test: it ignores lastIndex, which a /g pattern would carry from one call to the next.
  return targets.some((t) => (typeof t === 'string' ? matchesTarget(url, t) : url.href.search(t) !== -1));
}

function ownTraceHeader(headers: Record<string, string> | undefined): string | undefined {
  const key = headers && Object.keys(headers).find((k) => k.toLowerCase() === 'sentry-trace');
  return key ? headers[key] : undefined;
}

/**
 * Gives each API call to a target a fresh sentry-trace header, so the backend's Sentry error carries the trace id,
 * and records the call for the running test. A header the test set itself is kept and recorded.
 */
export function traceApiRequests(
  request: APIRequestContext,
  targets: SentryTraceTargets,
  baseURL?: string
): APIRequestContext {
  return new Proxy(request, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      // hasOwn, not `in`: `in` also matches toString and valueOf from Object's prototype.
      if (typeof prop !== 'string' || !Object.hasOwn(API_METHODS, prop)) return value.bind(target);
      return async (urlOrRequest: string | Request, options: ApiOptions) => {
        const url = resolveUrl(
          typeof urlOrRequest === 'string' ? urlOrRequest : urlOrRequest.url(),
          baseURL ?? UNKNOWN_BASE
        );
        const method = (
          API_METHODS[prop] ??
          options?.method ??
          (typeof urlOrRequest === 'string' ? 'GET' : urlOrRequest.method())
        ).toUpperCase();
        // A Request passed to fetch() sends its own headers too, so a trace header it carries is the test's own.
        const own =
          ownTraceHeader(options?.headers) ??
          (typeof urlOrRequest === 'string' ? undefined : urlOrRequest.headers()['sentry-trace']);
        let traceId = parseSentryTrace(own);
        let sent = options;
        if (!own && url && isTarget(url, targets)) {
          traceId = randomBytes(16).toString('hex');
          const header = `${traceId}-${randomBytes(8).toString('hex')}`;
          sent = { ...options, headers: { ...options?.headers, 'sentry-trace': header } };
        }
        const recorder = active;
        const path = url ? pathOf(url.href) : null;
        let response: APIResponse;
        try {
          response = await (value as (u: unknown, o: unknown) => Promise<APIResponse>).call(target, urlOrRequest, sent);
        } catch (error) {
          if (traceId && path) recorder?.recordCall({ traceId, method, path, status: null });
          throw error;
        }
        const status = response.status();
        if (traceId && path) recorder?.recordCall({ traceId, method, path, status });
        // A failing call to a host outside the targets is a setup gap the test page can point at.
        else if (path && status >= 500) recorder?.recordUntraced({ method, path, status });
        return response;
      };
    },
  });
}

export interface RecordSentryOptions {
  /** Where calls get a sentry-trace header. Default: every host. */
  targets?: SentryTraceTargets;
  /** The `baseURL` the context was made with, so a relative call is matched against `targets` by its real host. */
  baseURL?: string;
}

/**
 * Records a context the test fixtures don't create (`launchPersistentContext`, `connectOverCDP`, Electron) from now
 * until it closes, or traces an `APIRequestContext` made with `request.newContext()` (every host unless `targets`).
 */
export function recordSentry(context: BrowserContext): BrowserContext;
export function recordSentry(request: APIRequestContext, options?: RecordSentryOptions): APIRequestContext;
export function recordSentry(
  target: BrowserContext | APIRequestContext,
  options?: RecordSentryOptions
): BrowserContext | APIRequestContext {
  if (!('newPage' in target)) return traceApiRequests(target, options?.targets ?? [/^/], options?.baseURL);
  optIn(target);
  active?.watch(target);
  return target;
}

export async function traceRequestFixture(
  {
    request,
    baseURL,
    sentryTraceTargets,
  }: { request: APIRequestContext; baseURL: string | undefined; sentryTraceTargets: SentryTraceTargets | undefined },
  use: (request: APIRequestContext) => Promise<void>
): Promise<void> {
  const origin = baseURL ? resolveUrl(baseURL)?.origin : undefined;
  // Added to, never replacing, the baseURL's origin: listing another host must not stop tracing your own API.
  await use(traceApiRequests(request, [...(origin ? [origin] : []), ...(sentryTraceTargets ?? [])], baseURL));
}

/**
 * The options this package adds to Playwright's `use`. Type your config with it:
 * `defineConfig<SentryOptions>({ use: { sentryOrg: 'acme' } })`.
 */
export type SentryOptions = {
  /**
   * Your Sentry organization: `acme`, `acme.sentry.io` or `https://acme.sentry.io`. With it, a failed test that saw a
   * server error, a request with no answer, or a page crash gets a link to its Sentry errors.
   */
  sentryOrg: string | undefined;
  /** Your self-hosted Sentry's address, for that link. Leave unset on sentry.io. */
  sentryUrl: string | undefined;
  /** More hosts whose `request` calls get a sentry-trace header. Your `baseURL`'s origin always does. */
  sentryTraceTargets: SentryTraceTargets | undefined;
};

type Fixtures = SentryOptions & { _testdinoSentry: void };

/**
 * Playwright's `test`, recording the Sentry trace ids a failed test's pages and API calls used, so the app error
 * behind the failure can be looked up. Passing tests attach nothing.
 */
export const test = base.extend<Fixtures>({
  sentryOrg: [undefined, { option: true }],
  sentryUrl: [undefined, { option: true }],
  sentryTraceTargets: [undefined, { option: true }],
  _testdinoSentry: [recordTest, { auto: true }],
  context: watchContext,
  request: traceRequestFixture,
  browser: [watchNewContexts as never, { scope: 'worker' }],
});

export { expect };
