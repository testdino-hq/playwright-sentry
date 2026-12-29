# Guide

Options, troubleshooting and the full rules. To get started, see the [README](../README.md).

## Your own fixtures

If you already extend `test` with your own fixtures, extend this one instead:

```ts
import { test as base } from '@testdino/playwright-sentry';
export const test = base.extend({/* your fixtures */});
```

## API tests

Calls made with Playwright's `request` fixture get their own `sentry-trace` header, so a backend error behind an API test can be found too. A test that never opens a page does not launch a browser.

The header goes to your `baseURL`'s origin. To send it to more hosts, list them in `sentryTraceTargets`. Your `baseURL` keeps getting it:

```ts
test.use({ sentryTraceTargets: ['https://api.example.com', /\.internal\.example\.com/] });
```

A string matches by protocol, host and path, never as plain text, so `https://api.example.com` does not match `https://api.example.com.evil.net`. A string with no port, like `http://localhost`, matches every port. A string with a path, like `https://example.com/api`, matches that path and below. A pattern is tested against the full URL.

The header also follows a redirect the target answers with, to wherever it points.

## Contexts the test does not create

Pages opened with `browser.newContext()` or `browser.newPage()` are recorded, including a page shared from `beforeAll`. Wrap a `launchPersistentContext`, `connectOverCDP` or Electron context, or a `request.newContext()`, with `recordSentry`:

```ts
import { chromium, request } from '@playwright/test';
import { recordSentry } from '@testdino/playwright-sentry';

const context = recordSentry(await chromium.launchPersistentContext('./user-data'));

const baseURL = 'https://api.example.com';
const api = recordSentry(await request.newContext({ baseURL }), { baseURL });
```

A wrapped `request.newContext()` sends the header to every host. To limit it, pass `targets`, which work like `sentryTraceTargets`. Pass the same `baseURL` you made the context with, so a relative call like `api.get('/orders')` is matched by its real host.

## Typing your config

`sentryOrg`, `sentryUrl` and `sentryTraceTargets` are not Playwright's own options, so type the config with them, or TypeScript rejects them:

```ts
import { defineConfig } from '@playwright/test';
import type { SentryOptions } from '@testdino/playwright-sentry';

export default defineConfig<SentryOptions>({ use: { sentryOrg: 'your-org-slug' } });
```

`sentryOrg` takes `acme`, `acme.sentry.io` or `https://acme.sentry.io`. Anything else gets a warning and no links.

## Self-hosted Sentry

Set `sentryUrl` next to `sentryOrg`, and the links point to your server:

```ts
use: {
  sentryOrg: 'your-org-slug',
  sentryUrl: 'https://sentry.example.com',
},
```

## Reading the summary

The summary lists each failed test in a table, most likely app errors first:

| What the test saw          | What it means                                                                                                                                    | Link |
| :------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- | :--- |
| `500  POST /api/checkout`  | A request failed on the server. Most likely an app bug                                                                                           | Yes  |
| `Page error: TypeError: …` | The page crashed in the browser. Most likely an app bug, or a third-party script on the page                                                     | Yes  |
| `no answer  GET /api/me`   | The request got no response. The app may have hung, or the test ended or closed the page first                                                   | Yes  |
| `401  POST /api/orders`    | The server said no. Check the request the test made                                                                                              | No   |
| `No server or page error`  | Nothing crashed that the test could see. Check the test, or the page's content                                                                   | No   |
| `No traced requests`       | The app sent no trace ids. See the [README prerequisites](../README.md#prerequisites), or wrap a `request.newContext()` client in `recordSentry` | No   |

A test that fails and then passes on a retry is listed as flaky, with what its failed attempt recorded.

In a terminal, "Open in Sentry" is a link you can click. In CI, or when the output goes to a file, the full links are listed under the table instead, because a CI log shows link codes as text. Set `FORCE_HYPERLINK=1` or `FORCE_HYPERLINK=0` to choose.

If a call failed with a server error and carried no trace header, the reporter says so, because Sentry cannot be asked about it. This usually means the API is on another domain and the two settings in the [README prerequisites](../README.md#prerequisites) are missing:

```
  Setup gap: these calls failed with a server error but carried no valid sentry-trace header,
  so Sentry cannot be asked about them:
      502  GET /api/orders
```

## When a link finds nothing

- **Sentry is still processing.** A new error can take a little while to show, so a link opened right after a run may be empty at first.
- **Several tests hit the same bug.** The app's Sentry SDK drops an error identical to the one it sent just before (its Dedupe integration), so some links next to a real `500` can come up empty. The first test's link shows the error. To get every one, turn Dedupe off in the app's test environment: `integrations: (defaults) => defaults.filter((i) => i.name !== 'Dedupe')` in `Sentry.init`.
- **The test mocked the error.** A test that answers a request itself, with `page.route()` and `route.fulfill({ status: 500 })`, shows as a server error, because Playwright cannot tell a mocked answer from a real one. Its link finds nothing, because no server ran.
- **The app filtered it out.** An error your app's SDK drops (`ignoreErrors`, `beforeSend`, `sampleRate`) never reaches Sentry.

The opposite also happens: a test with no link can still have a server error in Sentry that the page never showed, like a call that answered 200 and then failed in the background. The command below finds those too.

## All errors behind a run

Each failed test gets its own link. To see every Sentry error behind the whole run in one list, collect the trace ids from all the files and search Sentry once with the [Sentry CLI](https://cli.sentry.dev):

```bash
TRACES=$(jq -r '.calls[].traceId, .pageTraces[]' test-results/*/testdino-sentry.json | sort -u | paste -sd, -)
sentry issues your-org-slug/ --query "trace:[$TRACES]"
```

Run it before the next test run, because Playwright empties `test-results/` when a run starts. `trace:[a,b,c]` finds errors with any of those trace ids, so 1 Sentry error behind 5 failed tests shows once.

## The report for AI agents

After a run with failures, the reporter writes `sentry-report.md` in Playwright's output folder (`test-results` by default) and prints its path. To put it somewhere else, or turn it off:

```ts
reporter: [
  ['list'],
  ['@testdino/playwright-sentry/reporter', { markdownReport: 'reports/failures.md' }], // or false
],
```

The path is relative to your config file. The file at that path is deleted when the next run starts its first test, or when a run fails before any test, so a report is never about an older run.

What is in it:

- **Groups, most likely app errors first.** Tests that failed on the same request are 1 group. Ids in a path don't count, so `/orders/123` and `/orders/456` are the same request. Tests that saw no app error are grouped by spec file and Playwright's error. Tests that report to different Sentry organizations are never in 1 group.
- **For each group:** 1 example of Playwright's error, a Sentry CLI command that finds the app errors, the Sentry link, and up to 20 of its tests.
- **Steps for the agent,** like opening the event from this run, and saying so when Sentry has nothing instead of guessing.

Good to know:

- The report does not hold the Sentry errors themselves. The agent needs access to your Sentry.
- A group's search uses up to 20 trace ids, from the tests that failed first. In a very large group, a rarer second bug can be missed: fix the first, then run again.
- An id mixed with letters, like `ORD-1234`, is not seen as an id, so those paths stay in separate groups.
- It has Playwright's error message, cut to 1,000 characters. URL query strings and the request headers Playwright logs are taken out, but text your page showed, or a value your test compared, stays. Check that before you share the file.
- It says how many failed tests are missing from it because they don't use this package's `test`.
- A test that Playwright stopped early, on `maxFailures` or Ctrl-C, is left out, because it did not fail.
- With shards, `npx playwright merge-reports` writes 1 report for all of them when it runs with your config.

## What is recorded

| Recorded                        | Never recorded               |
| :------------------------------ | :--------------------------- |
| Trace ids                       | Query strings                |
| HTTP method                     | Request and response bodies  |
| URL path, cut to 512 characters | Headers and cookies          |
| Status code                     | The Sentry events themselves |
| First line of a page crash      | Stack traces                 |

The query string is dropped, but the path is kept as it is. If your app puts an email or a token in the path itself, like `/reset/<token>`, that path is recorded.

A page crash is an error the page threw, or an exception it logged with `console.error`, the way a React error boundary does. Only its first line is kept, cut to 200 characters, like `TypeError: Cannot read properties of undefined (reading 'min')`. If your app puts personal data in an error message, that line is recorded.

The [report for AI agents](#the-report-for-ai-agents) also has Playwright's error message for the failed test. The attached file does not.

A failed test gets two attachments, shown in Playwright's HTML report:

| Attachment             | What it is                                                                                                                                           |
| :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| `testdino-sentry.json` | The trace ids, with the method, path and status of each call                                                                                         |
| `sentry-errors`        | A link to Sentry, filtered to those trace ids (needs `sentryOrg`). Only when a call failed with a server error or got no answer, or the page crashed |

The file is capped at 256 KiB, 1,000 calls, 100 page traces and 20 untraced calls, keeping the newest. Calls that failed or got no answer are kept over ones that succeeded. Its format is a small, versioned JSON document: see the [schema](../schema/testdino-sentry.v1.schema.json), the [examples](../schema/examples) and [how it works](how-it-works.md#the-file).

## Limits

- The package does not ask Sentry anything. It tells you which requests failed and where to look. Whether Sentry has an error for them is 1 click away.
- A crash the app reports to Sentry without throwing it or logging it to the console gets no link. The command in [All errors behind a run](#all-errors-behind-a-run) still finds it.
- WebSocket messages carry no trace header.
- The link searches up to 20 trace ids over the last 14 days: those of the calls that failed first, then the newest others.
- With more than one project, each row starts with its project's name, like `[firefox]`.
- Tested with Chromium, Playwright 1.66 and Sentry SDK 11.27. Firefox and WebKit are not tested yet.
