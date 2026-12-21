# playwright-sentry

Your Playwright test failed.

Did the app break, or did the test?

Playwright cannot tell you. It only sees the page.

If your app uses Sentry, the real reason is usually already there. This fixture connects the two.

When a test fails, it saves the Sentry trace ids that test touched. If the test saw a server error or a page crash, it gives you a link that opens Sentry on exactly those errors.

![A full Playwright run on a demo store. When it ends, the summary table lists each failed test with what it saw and an Open in Sentry link, then the Sentry CLI lists the app errors behind the run.](docs/demo.gif)

> Status: version 0.1.0. Not on npm yet.

## An example

A customer in India tries to place an order, and the test fails.

**Playwright tells you what it saw:**

```
Error: expect(locator).toContainText(expected) failed
Expected substring: "Order confirmed"
Received string:    "Something went wrong. Please try again."
```

That is true, and it does not help. The page showed an error. Why?

**This package tells you where to look:**

```
Sentry: 1 failed test recorded

  ┌────────────────────────────────────────────────────────────────┬─────────────────────────┬────────────────┐
  │   Test                                                         │ What the test saw       │ Sentry         │
  ├────────────────────────────────────────────────────────────────┼─────────────────────────┼────────────────┤
  │ ✘ checkout.spec.ts:17 › a customer in India can place an order │ 500  POST /api/checkout │ Open in Sentry │
  └────────────────────────────────────────────────────────────────┴─────────────────────────┴────────────────┘
```

**Sentry has the reason:**

```
TypeError: Cannot destructure property 'rate' of 'TAX_RATES[country]' as it is undefined.
  at calculateTax (tax.mjs:7)
```

The store ships to India, but nobody added a tax rate for it.

The test was right. The app was broken.

## How it works

Sentry's SDK puts a trace id on the requests your app makes and on the errors it reports. The fixture watches the test's own browser and API calls, keeps the trace ids it sees, and saves them when the test fails.

```mermaid
sequenceDiagram
    participant T as Playwright test
    participant A as Your app in the browser<br/>(Sentry SDK)
    participant B as Your backend<br/>(Sentry SDK)
    participant S as Your Sentry

    Note over T,S: While the test runs
    T->>A: uses the app
    A->>B: API call with a sentry-trace header
    B-->>S: backend error, same trace id
    A-->>S: frontend error, same trace id
    Note over T: The fixture reads the trace id from the<br/>request header and from the SDK's own upload

    Note over T,S: When the test fails
    T->>T: attaches testdino-sentry.json<br/>(trace ids, method, path, status)
    T->>T: attaches a Sentry search link
    Note over T,S: You open the link and Sentry shows the errors for those trace ids
```

The package sends nothing anywhere. It never calls Sentry and has no telemetry. More detail is in [docs/how-it-works.md](docs/how-it-works.md).

## Install

```bash
npm install --save-dev @testdino/playwright-sentry
```

It needs Node.js 20 or newer and `@playwright/test` 1.52 or newer, which you already have. It has no other dependencies.

## Use

1. Import `test` from this package instead of `@playwright/test`, in each spec you want checked:

   ```ts
   import { test, expect } from '@testdino/playwright-sentry';
   ```

2. Add the reporter and your Sentry organization slug to `playwright.config.ts`:

   ```ts
   import { defineConfig } from '@playwright/test';

   export default defineConfig({
     reporter: [['list'], ['@testdino/playwright-sentry/reporter']],
     use: {
       sentryOrg: 'your-org-slug',
       // sentryUrl: 'https://sentry.example.com', // only for self-hosted Sentry
     },
   });
   ```

A passing test attaches nothing. A failed test gets the note, and the link too when it saw an error. Both show in Playwright's HTML report:

| Attachment             | What it is                                                                                                                                           |
| :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| `testdino-sentry.json` | The trace ids, with the method, path and status of each call                                                                                         |
| `sentry-errors`        | A link to Sentry, filtered to those trace ids (needs `sentryOrg`). Only when a call failed with a server error or got no answer, or the page crashed |

A test that fails and then passes on a retry is listed in the summary as flaky, with what its failed attempt recorded.

If you already extend `test` with your own fixtures, extend this one instead:

```ts
import { test as base } from '@testdino/playwright-sentry';
export const test = base.extend({/* your fixtures */});
```

## What your app needs

Tracing must be on in the Sentry browser SDK. A low sample rate is enough, because the trace id is sent whether or not the trace is sampled.

```ts
Sentry.init({
  dsn: '...',
  integrations: [Sentry.browserTracingIntegration()],
  tracesSampleRate: 0.1,
});
```

If your API is on another domain, 2 more settings are needed:

| Setting                                                        | Where                    |
| :------------------------------------------------------------- | :----------------------- |
| Your API's address in `tracePropagationTargets`                | Sentry browser SDK setup |
| `sentry-trace` and `baggage` in `Access-Control-Allow-Headers` | Your API's CORS settings |

If these are missing, the reporter tells you. It lists each call that failed with a server error and carried no trace header:

```
  Setup gap: these calls failed with a server error but carried no valid sentry-trace header,
  so Sentry cannot be asked about them:
      502  GET /api/orders
```

## API tests

Calls made with Playwright's `request` fixture get their own `sentry-trace` header, so a backend error behind an API test can be found too. The header goes only to your `baseURL`'s origin. List other hosts with `sentryTraceTargets`:

```ts
test.use({ sentryTraceTargets: ['https://api.example.com', /\.internal\.example\.com/] });
```

A string matches a URL that starts with it and continues with `/`, `?`, `#`, `:` or nothing, so `https://api.example.com` does not match `https://api.example.com.evil.net`. A string with no port, like `http://localhost`, matches every port. A pattern is tested against the full URL.

A test that never opens a page does not launch a browser.

## Contexts the test does not create

Pages opened with `browser.newContext()` or `browser.newPage()` are recorded, including a page shared from `beforeAll`. Wrap a `launchPersistentContext`, `connectOverCDP` or Electron context, or a `request.newContext()`, with `recordSentry`:

```ts
import { recordSentry } from '@testdino/playwright-sentry';

const context = recordSentry(await chromium.launchPersistentContext(dir));
const api = recordSentry(await request.newContext(), { targets: ['https://api.example.com'] });
```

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

The file is capped at 256 KiB, 1,000 calls, 100 page traces and 20 untraced calls, keeping the newest. Its format is a small, versioned JSON document: see the [schema](schema/testdino-sentry.v1.schema.json) and the [examples](schema/examples).

## Reading the summary

The summary lists each failed test in a table, most likely app errors first:

| What the test saw          | What it means                                                                                                                         | Link |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ | :--- |
| `500  POST /api/checkout`  | A request failed on the server. Most likely an app bug                                                                                | Yes  |
| `Page error: TypeError: …` | The page crashed in the browser. Most likely an app bug, or a third-party script on the page                                          | Yes  |
| `no answer  GET /api/me`   | The request got no response. The app may have hung, or the test ended or closed the page first                                        | Yes  |
| `401  POST /api/orders`    | The server said no. Check the request the test made                                                                                   | No   |
| `No server or page error`  | Nothing crashed that the test could see. Check the test, or the page's content                                                        | No   |
| `No traced requests`       | The app sent no trace ids. See [What your app needs](#what-your-app-needs), or wrap a `request.newContext()` client in `recordSentry` | No   |

In a terminal, "Open in Sentry" is a link you can click. In CI, or when the output goes to a file, the full links are listed under the table instead, because a CI log shows link codes as text. Set `FORCE_HYPERLINK=1` or `FORCE_HYPERLINK=0` to choose.

A test with no link can still have a server error in Sentry that the page never showed, like a call that answered 200 and then failed in the background. The command below finds those too.

A test that mocks a response itself, with `page.route()` and `route.fulfill({ status: 500 })`, shows as a server error too: Playwright cannot tell a mocked answer from a real one. Its link finds nothing, because no server ran.

**A link that finds nothing, next to a real `500`.** The app's Sentry SDK drops an error identical to the one it sent just before (its Dedupe integration), so when several tests hit the same bug, some of their links can come up empty. The first test's link shows the error. To get every one, turn Dedupe off in the app's test environment: `integrations: (defaults) => defaults.filter((i) => i.name !== 'Dedupe')` in `Sentry.init`.

## All errors behind a run

Each failed test gets its own link. To see every Sentry error behind the whole run in one list, collect the trace ids from all the files and search Sentry once with the [Sentry CLI](https://cli.sentry.dev):

```bash
TRACES=$(jq -r '.calls[].traceId, .pageTraces[]' test-results/*/testdino-sentry.json | sort -u | paste -sd, -)
sentry issues your-org-slug/ --query "trace:[$TRACES]"
```

Run it before the next test run, because Playwright empties `test-results/` when a run starts. `trace:[a,b,c]` finds errors with any of those trace ids, so 1 Sentry error behind 5 failed tests shows once.

## Try the demo

The repo has a small store with 1 real bug, built on the real Sentry browser and Node SDKs. It is the example above, and it runs with no Sentry account:

```bash
git clone https://github.com/testdino-hq/playwright-sentry.git
cd playwright-sentry
npm install
npx playwright install chromium
npm run demo
```

1 of its 2 tests fails on purpose, and the summary shows the request behind it. To send the errors to your own Sentry project and get a working link:

```bash
SENTRY_DSN="https://...@....ingest.sentry.io/..." SENTRY_ORG="your-org-slug" npm run demo
```

See [examples/demo](examples/demo).

## Limits

- The fixture does not ask Sentry anything. It tells you which requests failed and where to look. Whether Sentry has an error for them is 1 click away.
- A crash the app reports to Sentry without throwing it or logging it to the console gets no link. The run-wide command in [All errors behind a run](#all-errors-behind-a-run) still finds it.
- Sentry can take a little while to show a new error, so a link opened right after a run may be empty at first.
- An error your app's SDK filters out (`ignoreErrors`, `beforeSend`, `sampleRate`) never reaches Sentry, so the link will not show it.
- WebSocket messages carry no trace header.
- The link searches up to 20 trace ids over the last 14 days: those of the calls that failed first, then the newest others.
- Tested with Chromium, Playwright 1.66 and Sentry SDK 11.27. Firefox and WebKit are not tested yet.

## Using it with TestDino

This package was built by [TestDino](https://testdino.com), a Playwright test reporting product, and it works without it.

TestDino reads the same file and does the lookup for you. After each run it checks every failed test against your Sentry, including errors Sentry receives late, and labels each test as an app error or a likely test problem, with the file and line. That part is a paid feature of the hosted product. See the [TestDino Sentry docs](https://docs.testdino.com/integrations/debugging/sentry).

## Development

```bash
npm install
npm test            # unit tests
npm run build
npm run test:e2e    # real browser, plus a run against the real Sentry SDKs
```

Set `PW_CHANNEL=chrome` to use an installed Chrome instead of downloading Chromium.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).

Sentry is a registered trademark of Functional Software, Inc. This project is not affiliated with or endorsed by Sentry.
