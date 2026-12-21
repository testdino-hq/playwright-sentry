import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, TestInfo } from '@playwright/test';
import {
  MAX_NOTE_BYTES,
  MAX_PAGE_ERRORS,
  MAX_PAGE_ERROR_LENGTH,
  MAX_PAGE_TRACES,
  MAX_PATH_LENGTH,
  MAX_RECORDED_CALLS,
  SENTRY_NOTE_NAME,
  MAX_UNTRACED,
  SentryCallRecorder,
  attachSentryNote,
  envelopeTraceId,
  metaTraceId,
  recordSentry,
  traceApiRequests,
  traceRequestFixture,
  parseSentryTrace,
  orgSlug,
  recordTest,
  sentrySearchUrl,
  watchContext,
  watchNewContexts,
  type SentryNote,
} from '../../src/index.js';

const TRACE = 'cacb49bcc1564b0ea79085ce83ec6e93';
const HEADER = `${TRACE}-b7ad6b7169203331-0`;

function fakeRequest(
  url: string,
  headers: Record<string, string>,
  method = 'GET',
  body: string | null = null,
  resourceType = 'fetch'
): Request {
  return {
    url: () => url,
    method: () => method,
    headers: () => headers,
    postDataBuffer: () => (body === null ? null : Buffer.from(body)),
    resourceType: () => resourceType,
  } as unknown as Request;
}

const PAGE_TRACE = '5f0e1c2d3b4a59687766554433221100';
const ENVELOPE_URL = 'https://o1.ingest.us.sentry.io/api/4508/envelope/?sentry_key=abc&sentry_version=7';
function envelope(header: object): string {
  return `${JSON.stringify({ sent_at: '2026-12-08T10:00:00Z', sdk: { name: 'sentry.javascript.react' }, ...header })}\n{"type":"event"}\n{"exception":{}}`;
}

function fakeResponse(request: Request, status: number, html = ''): Response {
  return {
    request: () => request,
    status: () => status,
    body: () => Promise.resolve(Buffer.from(html)),
  } as unknown as Response;
}

class FakeContext {
  private handlers = new Map<string, (arg: never) => void>();
  on(event: string, handler: (arg: never) => void) {
    this.handlers.set(event, handler);
    return this;
  }
  off(event: string) {
    this.handlers.delete(event);
    return this;
  }
  listening() {
    return this.handlers.size > 0;
  }
  hears(event: string) {
    return this.handlers.has(event);
  }
  emit(event: string, arg: unknown) {
    this.handlers.get(event)?.(arg as never);
  }
}

describe('parseSentryTrace', () => {
  it('returns the trace id from a valid header, sampled flag optional', () => {
    expect(parseSentryTrace(HEADER)).toBe(TRACE);
    expect(parseSentryTrace(`${TRACE}-b7ad6b7169203331`)).toBe(TRACE);
  });

  it('rejects malformed headers so garbage never reaches Sentry queries', () => {
    expect(parseSentryTrace(undefined)).toBeNull();
    expect(parseSentryTrace('not-a-trace')).toBeNull();
    expect(parseSentryTrace(`${TRACE.toUpperCase()}-b7ad6b7169203331-0`)).toBeNull();
    expect(parseSentryTrace(`${TRACE}]&query=x-b7ad6b7169203331-0`)).toBeNull();
  });
});

describe('SentryCallRecorder', () => {
  it('keeps the path only, never the query string', () => {
    const recorder = new SentryCallRecorder();
    const req = fakeRequest('https://api.example.com/api/users/42?email=a%40b.com&token=x', { 'sentry-trace': HEADER });
    recorder.onRequest(req);
    recorder.onResponse(fakeResponse(req, 500));

    expect(recorder.note().calls).toEqual([{ traceId: TRACE, method: 'GET', path: '/api/users/42', status: 500 }]);
    expect(JSON.stringify(recorder.note())).not.toContain('email');
  });

  it('ignores requests without a sentry-trace header', () => {
    const recorder = new SentryCallRecorder();
    recorder.onRequest(fakeRequest('https://cdn.example.com/app.js', {}));
    expect(recorder.note().calls).toEqual([]);
  });

  it('leaves status null when no response arrived (network failure)', () => {
    const recorder = new SentryCallRecorder();
    recorder.onRequest(fakeRequest('https://api.example.com/api/orders', { 'sentry-trace': HEADER }));
    expect(recorder.note().calls[0]?.status).toBeNull();
  });

  it('keeps only the newest calls past the cap', () => {
    const recorder = new SentryCallRecorder();
    for (let i = 0; i <= MAX_RECORDED_CALLS; i++) {
      recorder.onRequest(fakeRequest(`https://api.example.com/api/item/${i}`, { 'sentry-trace': HEADER }));
    }
    const calls = recorder.note().calls;
    expect(calls).toHaveLength(MAX_RECORDED_CALLS);
    expect(calls[0]?.path).toBe('/api/item/1');
    expect(calls.at(-1)?.path).toBe(`/api/item/${MAX_RECORDED_CALLS}`);
  });
});

// Bug caught: a 500 early in a busy test was the first call the cap dropped, so its link lost the failure.
describe('call caps keep failures', () => {
  it('drops answered calls before a failed one past the count cap', () => {
    const recorder = new SentryCallRecorder();
    recorder.recordCall({ traceId: TRACE, method: 'POST', path: '/api/checkout', status: 500 });
    for (let i = 0; i < MAX_RECORDED_CALLS; i++) {
      recorder.recordCall({ traceId: TRACE, method: 'GET', path: `/api/item/${i}`, status: 200 });
    }
    const calls = recorder.note().calls;
    expect(calls).toHaveLength(MAX_RECORDED_CALLS);
    expect(calls[0]).toMatchObject({ path: '/api/checkout', status: 500 });
  });

  it('drops answered calls before a failed one when the note is too big', () => {
    const recorder = new SentryCallRecorder();
    const long = '/api/' + 'x'.repeat(MAX_PATH_LENGTH);
    recorder.recordCall({ traceId: TRACE, method: 'POST', path: '/api/checkout', status: null });
    for (let i = 1; i < MAX_RECORDED_CALLS; i++) {
      recorder.recordCall({ traceId: TRACE, method: 'GET', path: long.slice(0, MAX_PATH_LENGTH), status: 200 });
    }
    const note = recorder.note();
    expect(Buffer.byteLength(JSON.stringify(note))).toBeLessThanOrEqual(MAX_NOTE_BYTES);
    expect(note.calls[0]).toMatchObject({ path: '/api/checkout', status: null });
  });

  // Bug caught: fetch(url, { method: 'patch' }) kept the lower case, which the note's schema rejects.
  it('records a browser method in upper case', () => {
    const recorder = new SentryCallRecorder();
    recorder.onRequest(fakeRequest('https://api.example.com/api/a', { 'sentry-trace': HEADER }, 'patch'));
    expect(recorder.note().calls[0]?.method).toBe('PATCH');
  });
});

describe('envelopeTraceId', () => {
  it('reads the trace id from a Sentry envelope header', () => {
    const req = fakeRequest(ENVELOPE_URL, {}, 'POST', envelope({ event_id: 'e1', trace: { trace_id: PAGE_TRACE } }));
    expect(envelopeTraceId(req)).toBe(PAGE_TRACE);
  });

  // Bug caught: an app sending events through a `tunnel` route lost every frontend crash.
  it('reads an envelope sent through a tunnel route', () => {
    const req = fakeRequest(
      'https://app.example.com/monitoring',
      {},
      'POST',
      envelope({ trace: { trace_id: PAGE_TRACE } })
    );
    expect(envelopeTraceId(req)).toBe(PAGE_TRACE);
  });

  it('ignores app POSTs that only look like one, and non-POSTs', () => {
    const appJson = `${JSON.stringify({ trace: { trace_id: PAGE_TRACE } })}\n`;
    expect(envelopeTraceId(fakeRequest('https://api.example.com/api/orders', {}, 'POST', appJson))).toBeNull();
    expect(envelopeTraceId(fakeRequest('https://api.example.com/upload', {}, 'POST', 'x'.repeat(10_000)))).toBeNull();
    const body = envelope({ trace: { trace_id: PAGE_TRACE } });
    expect(envelopeTraceId(fakeRequest(ENVELOPE_URL, {}, 'GET', body))).toBeNull();
  });

  it('rejects a malformed or missing trace id', () => {
    expect(
      envelopeTraceId(fakeRequest(ENVELOPE_URL, {}, 'POST', envelope({ trace: { trace_id: 'nope' } })))
    ).toBeNull();
    expect(envelopeTraceId(fakeRequest(ENVELOPE_URL, {}, 'POST', 'not json'))).toBeNull();
    expect(envelopeTraceId(fakeRequest(ENVELOPE_URL, {}, 'POST', null))).toBeNull();
  });
});

describe('page traces', () => {
  it('records envelope trace ids as page traces, not as calls', () => {
    const r = new SentryCallRecorder();
    r.onRequest(fakeRequest(ENVELOPE_URL, {}, 'POST', envelope({ trace: { trace_id: PAGE_TRACE } })));
    r.onRequest(
      fakeRequest(ENVELOPE_URL, { 'sentry-trace': HEADER }, 'POST', envelope({ trace: { trace_id: PAGE_TRACE } }))
    );
    expect(r.note()).toEqual({ v: 1, calls: [], pageTraces: [PAGE_TRACE] });
  });
});

describe('sentrySearchUrl', () => {
  it('builds an encoded issue search for the trace ids', () => {
    expect(sentrySearchUrl('acme', [TRACE])).toBe(
      `https://acme.sentry.io/issues/?query=${encodeURIComponent(`trace:[${TRACE}]`)}&statsPeriod=14d`
    );
  });

  // Bug caught: hundreds of ids made a URL too long for Sentry or a proxy to open.
  it('puts only the newest 20 ids in the link', () => {
    const ids = Array.from({ length: 300 }, (_, i) => i.toString(16).padStart(32, '0'));
    const url = decodeURIComponent(sentrySearchUrl('acme', ids)!);
    expect(url).toContain(ids.at(-1));
    expect(url).not.toContain(ids.at(-21));
    expect(url.match(/[0-9a-f]{32}/g)).toHaveLength(20);
  });

  it('links to a self-hosted Sentry when sentryUrl is set', () => {
    expect(sentrySearchUrl('acme', [TRACE], 'https://sentry.acme.internal/')).toBe(
      `https://sentry.acme.internal/organizations/acme/issues/?query=${encodeURIComponent(`trace:[${TRACE}]`)}&statsPeriod=14d`
    );
    expect(sentrySearchUrl('acme', [TRACE], 'javascript:alert(1)')).toBeNull();
    expect(sentrySearchUrl('acme', [TRACE], 'not a url')).toBeNull();
  });

  it('refuses an org slug that would change the host', () => {
    expect(sentrySearchUrl('evil.com/x', [TRACE])).toBeNull();
    expect(sentrySearchUrl('https://evil.com', [TRACE])).toBeNull();
    expect(sentrySearchUrl('acme', [])).toBeNull();
  });

  // Bug caught: 'acme.sentry.io' gave no link and no warning, and the summary then said "Set sentryOrg".
  it('accepts the org as its sentry.io host or address', () => {
    for (const org of ['acme', 'acme.sentry.io', 'https://acme.sentry.io/', ' ACME.sentry.io ']) {
      expect(orgSlug(org)?.toLowerCase()).toBe('acme');
    }
    expect(sentrySearchUrl('https://acme.sentry.io', [TRACE])).toBe(sentrySearchUrl('acme', [TRACE]));
    expect(orgSlug('acme.example.com')).toBeNull();
  });
});

describe('note limits', () => {
  // Bug caught: a reader that enforces the format drops a note over 256 KiB, or with a path over 512 chars, whole.
  it('cuts long paths and drops the oldest calls until the note fits', () => {
    const recorder = new SentryCallRecorder();
    const long = '/api/' + 'x'.repeat(2000);
    for (let i = 0; i < MAX_RECORDED_CALLS; i++) {
      recorder.onRequest(fakeRequest(`https://api.example.com${long}${i}`, { 'sentry-trace': HEADER }));
    }
    const note = recorder.note();
    expect(Buffer.byteLength(JSON.stringify(note))).toBeLessThanOrEqual(MAX_NOTE_BYTES);
    expect(note.calls.every((c) => c.path.length <= MAX_PATH_LENGTH)).toBe(true);
    expect(note.calls.length).toBeGreaterThan(0);
  });

  // Bug caught: past the cap the recorder kept the first page traces and lost the crash at the end.
  it('keeps the newest page traces past the cap', () => {
    const recorder = new SentryCallRecorder();
    const ids = Array.from({ length: MAX_PAGE_TRACES + 5 }, (_, i) => i.toString(16).padStart(32, '0'));
    for (const id of ids) {
      recorder.onRequest(fakeRequest(ENVELOPE_URL, {}, 'POST', envelope({ trace: { trace_id: id } })));
    }
    const traces = recorder.note().pageTraces;
    expect(traces).toHaveLength(MAX_PAGE_TRACES);
    expect(traces.at(-1)).toBe(ids.at(-1));
    expect(traces).not.toContain(ids[0]);
  });

  // Bug caught: a trace seen again stayed oldest and was evicted though the page was still using it.
  it('treats a trace seen again as newest', () => {
    const recorder = new SentryCallRecorder();
    const send = (id: string) =>
      recorder.onRequest(fakeRequest(ENVELOPE_URL, {}, 'POST', envelope({ trace: { trace_id: id } })));
    const ids = Array.from({ length: MAX_PAGE_TRACES }, (_, i) => (i + 1).toString(16).padStart(32, '0'));
    ids.forEach(send);
    send(ids[0]);
    send('f'.repeat(32));
    expect(recorder.note().pageTraces).toContain(ids[0]);
    expect(recorder.note().pageTraces).not.toContain(ids[1]);
  });
});

describe('recordTest', () => {
  let dir: string;
  let attach: ReturnType<typeof vi.fn>;

  function fakeTestInfo(status: TestInfo['status'], expectedStatus: TestInfo['status'] = 'passed'): TestInfo {
    return {
      status,
      expectedStatus,
      title: 'customer places an order',
      outputPath: (name: string) => join(dir, name),
      attach,
    } as unknown as TestInfo;
  }

  async function run(testInfo: TestInfo, sentryOrg?: string) {
    const context = new FakeContext();
    await recordTest(
      { sentryOrg },
      async () => {
        await watchContext({ context: context as never }, async () => {});
        const req = fakeRequest('https://api.example.com/api/orders', { 'sentry-trace': HEADER });
        context.emit('request', req);
        context.emit('response', fakeResponse(req, 500));
      },
      testInfo
    );
  }

  async function noteOf(): Promise<SentryNote> {
    const [, options] = attach.mock.calls[0] as [string, { path: string }];
    return JSON.parse(await readFile(options.path, 'utf8')) as SentryNote;
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'td-sentry-'));
    attach = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('attaches nothing when the test passes', async () => {
    await run(fakeTestInfo('passed'));
    expect(attach).not.toHaveBeenCalled();
  });

  it('attaches nothing for an expected failure (test.fail)', async () => {
    await run(fakeTestInfo('failed', 'failed'));
    expect(attach).not.toHaveBeenCalled();
  });

  it('attaches the note by path, as a .json file, when the test fails', async () => {
    await run(fakeTestInfo('failed'));

    expect(attach).toHaveBeenCalledTimes(1);
    const [name, options] = attach.mock.calls[0] as [string, { path?: string; body?: unknown; contentType: string }];
    expect(name).toBe(SENTRY_NOTE_NAME);
    expect(options.body).toBeUndefined();
    expect(options.path).toBe(join(dir, SENTRY_NOTE_NAME));
    expect(await noteOf()).toEqual({
      v: 1,
      calls: [{ traceId: TRACE, method: 'GET', path: '/api/orders', status: 500 }],
      pageTraces: [],
    });
  });

  it('records contexts the test opens itself, then restores browser.newContext', async () => {
    const own = new FakeContext();
    const originalNewContext = vi.fn().mockResolvedValue(own);
    const browser = { newContext: originalNewContext };
    await watchNewContexts({ browser: browser as never }, async (b) => {
      await recordTest(
        { sentryOrg: undefined },
        async () => {
          const created = (await b.newContext()) as unknown as FakeContext;
          const req = fakeRequest('https://api.example.com/api/orders', { 'sentry-trace': HEADER }, 'POST');
          created.emit('request', req);
          created.emit('response', fakeResponse(req, 500));
        },
        fakeTestInfo('failed')
      );
    });

    expect(browser.newContext).toBe(originalNewContext);
    expect((await noteOf()).calls).toEqual([{ traceId: TRACE, method: 'POST', path: '/api/orders', status: 500 }]);
  });

  // Bug caught: a page shared from beforeAll was made while no test ran, so no test using it recorded anything.
  it('records a context made outside a test, in every test, until it closes', async () => {
    const shared = new FakeContext();
    const browser = { newContext: vi.fn().mockResolvedValue(shared) };
    await watchNewContexts({ browser: browser as never }, async (b) => {
      await b.newContext();
      const useShared = () => {
        const req = fakeRequest('https://api.example.com/api/orders', { 'sentry-trace': HEADER }, 'POST');
        shared.emit('request', req);
        shared.emit('response', fakeResponse(req, 500));
      };
      await recordTest({ sentryOrg: undefined }, async () => useShared(), fakeTestInfo('failed'));
      expect((await noteOf()).calls).toEqual([{ traceId: TRACE, method: 'POST', path: '/api/orders', status: 500 }]);

      shared.emit('close', undefined);
      attach.mockClear();
      await recordTest({ sentryOrg: undefined }, async () => useShared(), fakeTestInfo('failed'));
      expect((await noteOf()).calls).toEqual([]);
    });
  });

  // Bug caught: a context that outlives the test kept feeding a finished test's recorder.
  it('stops listening when the test ends', async () => {
    const context = new FakeContext();
    await recordTest(
      { sentryOrg: undefined },
      async () => {
        await watchContext({ context: context as never }, async () => {});
        expect(context.listening()).toBe(true);
        expect(context.hears('weberror') && context.hears('console')).toBe(true);
      },
      fakeTestInfo('passed')
    );
    expect(context.listening()).toBe(false);
  });

  it('restores browser.newContext even when the test throws', async () => {
    const originalNewContext = vi.fn();
    const browser = { newContext: originalNewContext };
    await expect(
      watchNewContexts({ browser: browser as never }, async () => {
        throw new Error('test body failed');
      })
    ).rejects.toThrow('test body failed');
    expect(browser.newContext).toBe(originalNewContext);
  });

  it('adds a Sentry search link when sentryOrg is set', async () => {
    await run(fakeTestInfo('timedOut'), 'acme');
    expect(attach).toHaveBeenCalledWith('sentry-errors', {
      body: expect.stringContaining(`https://acme.sentry.io/issues/?query=`),
      contentType: 'text/uri-list',
    });
  });

  // Bug caught: the note was written before a failed page's body was read, so the page's trace was lost.
  it('waits for a failed page body before writing the note', async () => {
    const context = new FakeContext();
    await recordTest(
      { sentryOrg: undefined },
      async () => {
        await watchContext({ context: context as never }, async () => {});
        const doc = fakeRequest('https://app.example.com/orders', {}, 'GET', null, 'document');
        const late = {
          request: () => doc,
          status: () => 500,
          body: () =>
            new Promise((resolve) =>
              setTimeout(() => resolve(Buffer.from(`<meta name="sentry-trace" content="${HEADER}">`)), 20)
            ),
        };
        context.emit('response', late);
      },
      fakeTestInfo('failed')
    );
    expect((await noteOf()).calls).toEqual([{ traceId: TRACE, method: 'GET', path: '/orders', status: 500 }]);
  });

  // Bug caught: 20+ later calls with their own trace ids pushed the failed call's id out of the link.
  it('keeps the failed call in the link when later calls would push it out', async () => {
    const failedId = 'f'.repeat(32);
    const later = Array.from({ length: 25 }, (_, i) => ({
      traceId: i.toString(16).padStart(32, '0'),
      method: 'DELETE',
      path: `/api/cleanup/${i}`,
      status: 204,
    }));
    const note: SentryNote = {
      v: 1,
      calls: [{ traceId: failedId, method: 'POST', path: '/api/checkout', status: 500 }, ...later],
      pageTraces: [],
    };
    await attachSentryNote(fakeTestInfo('failed'), note, 'acme');
    const [, { body }] = attach.mock.calls.find(([name]) => name === 'sentry-errors') as [string, { body: string }];
    expect(decodeURIComponent(body)).toContain(failedId);
  });

  // Bug caught: every failed test got a link, so a test that saw no error opened an empty Sentry search.
  it('attaches no link when no call failed and the page did not crash', async () => {
    const note: SentryNote = {
      v: 1,
      calls: [{ traceId: TRACE, method: 'POST', path: '/api/orders', status: 401 }],
      pageTraces: ['2'.repeat(32)],
    };
    await attachSentryNote(fakeTestInfo('failed'), note, 'acme');
    expect(attach.mock.calls.map(([name]) => name)).toEqual([SENTRY_NOTE_NAME]);
  });

  it('attaches a link for a page crash even when every call succeeded', async () => {
    const note: SentryNote = {
      v: 1,
      calls: [{ traceId: TRACE, method: 'GET', path: '/api/cart', status: 200 }],
      pageTraces: [],
      pageErrors: ["TypeError: Cannot read properties of undefined (reading 'min')"],
    };
    await attachSentryNote(fakeTestInfo('failed'), note, 'acme');
    expect(attach).toHaveBeenCalledWith('sentry-errors', expect.objectContaining({ contentType: 'text/uri-list' }));
  });

  it('never fails the test when attaching throws', async () => {
    attach.mockRejectedValue(new Error('disk full'));
    await expect(run(fakeTestInfo('failed'))).resolves.toBeUndefined();
  });
});

describe('page errors', () => {
  const thrown = (error: Error) => ({ error: () => error });
  const logged = (text: string, type = 'error') => ({ type: () => type, text: () => text });

  it('records a thrown error with its type, first line only, capped', () => {
    const recorder = new SentryCallRecorder();
    const context = new FakeContext();
    recorder.watch(context as never);
    context.emit('weberror', thrown(new TypeError('price is undefined')));
    context.emit('weberror', thrown(new Error(`Error: ${'x'.repeat(500)}\n    at render (app.js:1:1)`)));
    const errors = recorder.note().pageErrors!;
    expect(errors[0]).toBe('TypeError: price is undefined');
    expect(errors[1]).toHaveLength(MAX_PAGE_ERROR_LENGTH);
    expect(errors[1]).not.toContain('at render');
  });

  // Bug caught: a crash a React error boundary catches is only logged, so listening for thrown errors missed it.
  it('records an exception the app logged, and skips other console errors', () => {
    const recorder = new SentryCallRecorder();
    const context = new FakeContext();
    recorder.watch(context as never);
    context.emit(
      'console',
      logged("TypeError: Cannot read properties of undefined (reading '0')\n    at vh (main.js:2:1)")
    );
    context.emit('console', logged('Failed to load resource: the server responded with a status of 500 ()'));
    context.emit('console', logged('TypeError: looks like one, but it is a warning', 'warning'));
    expect(recorder.note().pageErrors).toEqual(["TypeError: Cannot read properties of undefined (reading '0')"]);
  });

  // Bug caught: console.error(new Error('x')) logs "Error: x", and React 19 logs "%o\n\n%s" first; both were missed.
  it('records a plain Error and one after a format string, from the error on', () => {
    const recorder = new SentryCallRecorder();
    const context = new FakeContext();
    recorder.watch(context as never);
    context.emit('console', logged('Error: Payment failed\n    at pay (app.js:1:1)'));
    context.emit('console', logged('%o\n\n%s\n\n%s\n Error: Cart total is NaN\n    at Cart (app.js:9:9)'));
    context.emit('console', logged('Uncaught RangeError: bad size'));
    context.emit('console', logged('An error occurred while saving'));
    context.emit('console', logged('TypeError'));
    context.emit('console', logged('Errors were found in the form'));
    // An app's own log line is no crash: only a stack makes a mid-text error one.
    context.emit('console', logged('Payment Error: card declined'));
    context.emit('console', logged('[api] Network Error: timeout'));
    expect(recorder.note().pageErrors).toEqual([
      'Error: Payment failed',
      'Error: Cart total is NaN',
      'Uncaught RangeError: bad size',
      'TypeError',
    ]);
  });

  it('strips terminal control characters from an error', () => {
    const recorder = new SentryCallRecorder();
    recorder.recordPageError('Error: \u001b]8;;https://evil.example/\u0007click\u001b[31m');
    expect(recorder.note().pageErrors).toEqual(['Error: ]8;;https://evil.example/click[31m']);
  });

  it('writes no pageErrors field when the page did not crash', () => {
    expect(new SentryCallRecorder().note()).not.toHaveProperty('pageErrors');
  });

  it('keeps the newest past the cap, and a repeat counts once as newest', () => {
    const recorder = new SentryCallRecorder();
    for (let i = 0; i < MAX_PAGE_ERRORS + 3; i++) recorder.recordPageError(`Error: ${i}`);
    recorder.recordPageError('Error: 5');
    const errors = recorder.note().pageErrors!;
    expect(errors).toHaveLength(MAX_PAGE_ERRORS);
    expect(errors.at(-1)).toBe('Error: 5');
    expect(errors).not.toContain('Error: 0');
    expect(new Set(errors).size).toBe(errors.length);
  });
});

describe('untraced calls', () => {
  // Bug caught: an API on another domain sent no sentry-trace header, and its 500 read as "the test's fault".
  it('records a 5xx fetch with no sentry-trace header, path only', () => {
    const r = new SentryCallRecorder();
    const req = fakeRequest('https://api.other.com/api/orders?token=x', {});
    r.onRequest(req);
    r.onResponse(fakeResponse(req, 502));
    expect(r.note().untraced).toEqual([{ method: 'GET', path: '/api/orders', status: 502 }]);
  });

  // Bug caught: a 5xx with a sentry-trace header that didn't parse was neither recorded nor listed as a setup gap.
  it('lists a 5xx whose sentry-trace header does not parse as untraced', () => {
    const r = new SentryCallRecorder();
    const req = fakeRequest('https://api.example.com/api/orders', { 'sentry-trace': 'undefined' });
    r.onRequest(req);
    r.onResponse(fakeResponse(req, 500));
    expect(r.note().calls).toEqual([]);
    expect(r.note().untraced).toEqual([{ method: 'GET', path: '/api/orders', status: 500 }]);
  });

  it('skips 4xx, static assets, and a failing Sentry envelope POST', () => {
    const r = new SentryCallRecorder();
    const notFound = fakeRequest('https://api.other.com/api/orders', {});
    const script = fakeRequest('https://cdn.example.com/app.js', {}, 'GET', null, 'script');
    const tunnel = fakeRequest(
      'https://app.example.com/monitoring',
      {},
      'POST',
      envelope({ trace: { trace_id: PAGE_TRACE } })
    );
    r.onResponse(fakeResponse(notFound, 404));
    r.onResponse(fakeResponse(script, 500));
    r.onResponse(fakeResponse(tunnel, 503));
    expect(r.note()).toEqual({ v: 1, calls: [], pageTraces: [] });
  });

  it('keeps the newest past the cap', () => {
    const r = new SentryCallRecorder();
    for (let i = 0; i <= MAX_UNTRACED; i++) {
      const req = fakeRequest(`https://api.other.com/api/${i}`, {});
      r.onResponse(fakeResponse(req, 500));
    }
    const untraced = r.note().untraced!;
    expect(untraced).toHaveLength(MAX_UNTRACED);
    expect(untraced[0]?.path).toBe('/api/1');
  });
});

describe('server-rendered pages', () => {
  const META = `<html><head><meta name="sentry-trace" content="${HEADER}"/></head><body>500</body></html>`;

  it('reads the trace id from the meta tag, either attribute order', () => {
    expect(metaTraceId(META)).toBe(TRACE);
    expect(metaTraceId(`<meta content="${HEADER}" name="sentry-trace">`)).toBe(TRACE);
    expect(metaTraceId('<meta name="sentry-trace" content="garbage">')).toBeNull();
  });

  // Bug caught: a page that 500ed during server rendering sent no header, so its server error was never asked about.
  it('records a failed page load by its meta trace, waiting for the body before the note', async () => {
    const r = new SentryCallRecorder();
    const doc = fakeRequest('https://app.example.com/orders/42', {}, 'GET', null, 'document');
    r.onResponse(fakeResponse(doc, 500, META));
    await r.settle();
    expect(r.note().calls).toEqual([{ traceId: TRACE, method: 'GET', path: '/orders/42', status: 500 }]);
  });

  it('falls back to untraced when the page has no meta tag', async () => {
    const r = new SentryCallRecorder();
    const doc = fakeRequest('https://app.example.com/orders/42', {}, 'GET', null, 'document');
    r.onResponse(fakeResponse(doc, 500, '<html>Internal Server Error</html>'));
    await r.settle();
    expect(r.note().untraced).toEqual([{ method: 'GET', path: '/orders/42', status: 500 }]);
  });

  it('never waits on a body that does not arrive for longer than the cap', async () => {
    vi.useFakeTimers();
    try {
      const r = new SentryCallRecorder();
      const doc = fakeRequest('https://app.example.com/', {}, 'GET', null, 'document');
      const stuck = { request: () => doc, status: () => 500, body: () => new Promise(() => {}) } as unknown as Response;
      r.onResponse(stuck);
      const settled = r.settle();
      await vi.advanceTimersByTimeAsync(2000);
      await expect(settled).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('API requests', () => {
  type Sent = { url: string; options?: { headers?: Record<string, string>; method?: string } };
  function fakeApi(status = 500) {
    const sent: Sent[] = [];
    const respond = (url: string, options?: Sent['options']) => {
      sent.push({ url, options });
      return Promise.resolve({ status: () => status });
    };
    const api = { get: respond, post: respond, fetch: respond, dispose: vi.fn() };
    return { api: api as unknown as import('@playwright/test').APIRequestContext, sent };
  }

  async function inTest(body: () => Promise<void>): Promise<SentryNote | null> {
    const dir = await mkdtemp(join(tmpdir(), 'td-api-'));
    let note: SentryNote | null = null;
    const attach = vi.fn(async (name: string, o: { path?: string }) => {
      if (name === SENTRY_NOTE_NAME) note = JSON.parse(await readFile(o.path!, 'utf8')) as SentryNote;
    });
    const info = {
      status: 'failed',
      expectedStatus: 'passed',
      title: 't',
      outputPath: (n: string) => join(dir, n),
      attach,
    };
    await recordTest({ sentryOrg: undefined }, body, info as unknown as TestInfo);
    await rm(dir, { recursive: true, force: true });
    return note;
  }

  // Bug caught: API-only tests sent no trace header, so every backend error read as "no requests".
  it('gives each call to the base URL a fresh trace header and records it', async () => {
    const { api, sent } = fakeApi();
    const note = await inTest(async () => {
      await traceRequestFixture(
        { request: api, baseURL: 'https://shop.example.com/app/', sentryTraceTargets: undefined },
        async (request) => {
          await request.get('/api/orders?id=1');
          await request.post('https://shop.example.com/api/cart');
        }
      );
    });
    const headers = sent.map((s) => s.options?.headers?.['sentry-trace']);
    expect(headers.every((h) => parseSentryTrace(h) !== null)).toBe(true);
    expect(parseSentryTrace(headers[0])).not.toBe(parseSentryTrace(headers[1]));
    expect(note!.calls).toEqual([
      { traceId: parseSentryTrace(headers[0]), method: 'GET', path: '/api/orders', status: 500 },
      { traceId: parseSentryTrace(headers[1]), method: 'POST', path: '/api/cart', status: 500 },
    ]);
  });

  it('sends no header to other hosts, and lists their 5xx as untraced', async () => {
    const { api, sent } = fakeApi();
    const note = await inTest(async () => {
      await traceRequestFixture(
        { request: api, baseURL: 'https://shop.example.com', sentryTraceTargets: undefined },
        async (request) => {
          await request.get('https://payments.example.net/v1/charge');
        }
      );
    });
    expect(sent[0]?.options?.headers?.['sentry-trace']).toBeUndefined();
    expect(note!.calls).toEqual([]);
    expect(note!.untraced).toEqual([{ method: 'GET', path: '/v1/charge', status: 500 }]);
  });

  it('keeps a sentry-trace header the test set itself, and uses the targets option', async () => {
    const { api, sent } = fakeApi();
    const note = await inTest(async () => {
      const request = traceApiRequests(api, [/payments\.example\.net/]);
      await request.fetch('https://payments.example.net/v1/charge', { method: 'put' });
      await request.get('https://payments.example.net/v1/x', { headers: { 'Sentry-Trace': HEADER } });
    });
    expect(parseSentryTrace(sent[0]?.options?.headers?.['sentry-trace'])).not.toBeNull();
    expect(sent[1]?.options?.headers).toEqual({ 'Sentry-Trace': HEADER });
    expect(note!.calls.map((c) => [c.method, c.traceId === TRACE])).toEqual([
      ['PUT', false],
      ['GET', true],
    ]);
  });

  // Bug caught: a /g pattern kept lastIndex between calls, so every second call to a target got no header.
  it('matches a /g pattern on every call', async () => {
    const { api, sent } = fakeApi(200);
    const request = traceApiRequests(api, [/payments\.example\.net/g]);
    await request.get('https://payments.example.net/v1/a');
    await request.get('https://payments.example.net/v1/b');
    expect(sent.map((s) => parseSentryTrace(s.options?.headers?.['sentry-trace']) !== null)).toEqual([true, true]);
  });

  // Bug caught: a string target was a plain prefix, so it also matched a longer host name.
  it('matches a string target on whole URL parts only', async () => {
    const { api, sent } = fakeApi(200);
    const request = traceApiRequests(api, [
      'https://api.example.com',
      'https://shop.example.com/v1',
      'http://localhost',
    ]);
    for (const url of [
      'https://api.example.com/orders',
      'https://api.example.com',
      'https://shop.example.com/v1/cart',
      'https://api.example.com.evil.net/orders',
      'https://shop.example.com/v10/cart',
      'https://api.example.com:8443/orders',
      'http://localhost:3000/api/x',
      'http://localhost.evil.net/api/x',
    ]) {
      await request.get(url);
    }
    expect(sent.map((s) => parseSentryTrace(s.options?.headers?.['sentry-trace']) !== null)).toEqual([
      true,
      true,
      true,
      false,
      false,
      true,
      true,
      false,
    ]);
  });

  // Bug caught: the target was compared as text, so a user:password part that began with it sent the header elsewhere.
  it('never sends the header to another host hidden behind a user:password part', async () => {
    const { api, sent } = fakeApi(200);
    const request = traceApiRequests(api, ['https://api.example.com']);
    await request.get('https://api.example.com:x@evil.example/steal');
    await request.get('https://api.example.com@evil.example/steal');
    expect(sent.map((s) => s.options?.headers?.['sentry-trace'])).toEqual([undefined, undefined]);
  });

  // Bug caught: listing another host in sentryTraceTargets replaced the baseURL, so the app's own API lost its header.
  it('adds sentryTraceTargets to the baseURL origin instead of replacing it', async () => {
    const { api, sent } = fakeApi(200);
    await traceRequestFixture(
      { request: api, baseURL: 'https://shop.example.com', sentryTraceTargets: ['https://api.example.com'] },
      async (request) => {
        await request.get('/api/cart');
        await request.get('https://api.example.com/v1/x');
        await request.get('https://other.example.net/v1/x');
      }
    );
    expect(sent.map((s) => parseSentryTrace(s.options?.headers?.['sentry-trace']) !== null)).toEqual([
      true,
      true,
      false,
    ]);
  });

  // Bug caught: a browser Request handed to fetch() lost its own sentry-trace header to a new one.
  it('keeps the sentry-trace header of a Request passed to fetch', async () => {
    const { api, sent } = fakeApi();
    const note = await inTest(async () => {
      const request = traceApiRequests(api, ['https://shop.example.com']);
      await request.fetch(fakeRequest('https://shop.example.com/api/cart', { 'sentry-trace': HEADER }, 'POST'));
    });
    expect(sent[0]?.options?.headers?.['sentry-trace']).toBeUndefined();
    expect(note!.calls).toEqual([{ traceId: TRACE, method: 'POST', path: '/api/cart', status: 500 }]);
  });

  it('passes other members through, bound to the real context', async () => {
    const { api } = fakeApi();
    await traceApiRequests(api, []).dispose();
    expect((api as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).toHaveBeenCalled();
  });

  // Bug caught: toString and valueOf were wrapped as API calls, so String(request) threw and left rejected promises.
  it('leaves toString and valueOf alone', () => {
    const { api } = fakeApi();
    const request = traceApiRequests(api, []);
    expect(() => String(request)).not.toThrow();
    expect(request.valueOf()).toBe(api);
  });

  it('recordSentry traces a hand-made request context on every host', async () => {
    const { api, sent } = fakeApi(200);
    await recordSentry(api).get('https://anywhere.example.org/x');
    expect(parseSentryTrace(sent[0]?.options?.headers?.['sentry-trace'])).not.toBeNull();
  });

  // Bug caught: a context made with { baseURL } called with a relative path got no header and no record.
  it('recordSentry traces and records relative calls, by baseURL when given', async () => {
    const { api, sent } = fakeApi();
    const note = await inTest(async () => {
      await recordSentry(api).get('/api/orders');
      const scoped = recordSentry(api, { baseURL: 'https://shop.example.com', targets: ['https://shop.example.com'] });
      await scoped.post('/api/cart');
    });
    expect(sent.every((s) => parseSentryTrace(s.options?.headers?.['sentry-trace']) !== null)).toBe(true);
    expect(note!.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/orders', 'POST /api/cart']);
  });

  it('sends no header on a relative call when targets are strings and no baseURL is given', async () => {
    const { api, sent } = fakeApi(200);
    await recordSentry(api, { targets: ['https://shop.example.com'] }).get('/api/cart');
    expect(sent[0]?.options?.headers?.['sentry-trace']).toBeUndefined();
  });
});

describe('recordSentry with a browser context', () => {
  // Bug caught: launchPersistentContext and connectOverCDP contexts were never watched.
  it('watches an opted-in context in every later test until it closes', async () => {
    const persistent = Object.assign(new FakeContext(), { newPage: vi.fn() });
    recordSentry(persistent as unknown as import('@playwright/test').BrowserContext);
    const seen: boolean[] = [];
    const info = { status: 'passed', expectedStatus: 'passed' } as unknown as TestInfo;
    await recordTest({ sentryOrg: undefined }, async () => void seen.push(persistent.hears('request')), info);
    await recordTest({ sentryOrg: undefined }, async () => void seen.push(persistent.hears('request')), info);
    persistent.emit('close', undefined);
    await recordTest({ sentryOrg: undefined }, async () => void seen.push(persistent.hears('request')), info);
    expect(seen).toEqual([true, true, false]);
  });
});
