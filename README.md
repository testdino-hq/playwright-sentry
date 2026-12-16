# playwright-sentry

A Playwright fixture that ties a failed test to the errors your app reported to Sentry while it ran.

When a test fails, you usually cannot tell from the test alone whether the app broke or the test did. If your app already uses Sentry, the answer is often sitting there. This package writes down the Sentry trace ids the failed test touched and gives you a link that opens Sentry filtered to exactly those requests.

> Status: version 0.1.0. Not on npm yet.

Playwright tells you what the test saw:

```
Error: expect(locator).toContainText(expected) failed
Expected substring: "Order confirmed"
Received string:    "Something went wrong. Please try again."
```

This package adds where to look:

```
Sentry: 1 failed test recorded
  ✘ checkout.spec.ts:17 › a customer in India can place an order
      500  POST /api/checkout
      Open in Sentry: https://your-org.sentry.io/issues/?query=trace%3A%5Be46ef43c…%5D&statsPeriod=14d
```

And Sentry has the reason: `TypeError` in `calculateTax`, because the store has no tax rate for India.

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

It needs `@playwright/test` 1.52 or newer, which you already have. It has no other dependencies.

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

A passing test attaches nothing. A failed test gets 2 attachments, which also show in Playwright's HTML report:

| Attachment             | What it is                                                        |
| :--------------------- | :---------------------------------------------------------------- |
| `testdino-sentry.json` | The trace ids, with the method, path and status of each call      |
| `sentry-errors`        | A link to Sentry, filtered to those trace ids (needs `sentryOrg`) |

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
  Setup gap: these calls failed with a server error but carried no sentry-trace header,
  so Sentry cannot be asked about them:
      502  GET /api/orders
```

## API tests

Calls made with Playwright's `request` fixture get their own `sentry-trace` header, so a backend error behind an API test can be found too. The header goes only to your `baseURL`'s origin. List other hosts with `sentryTraceTargets`:

```ts
test.use({ sentryTraceTargets: ['https://api.example.com', /\.internal\.example\.com/] });
```

A test that never opens a page does not launch a browser.

## Contexts the test does not create

Pages in contexts opened with `browser.newContext()` are recorded. Wrap a `launchPersistentContext`, `connectOverCDP` or Electron context, or a `request.newContext()`, with `recordSentry`:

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

The file is capped at 256 KiB, 1,000 calls, 100 page traces and 20 untraced calls, keeping the newest. Its format is a small, versioned JSON document: see the [schema](schema/testdino-sentry.v1.schema.json) and the [examples](schema/examples).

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
- Sentry can take a little while to show a new error, so a link opened right after a run may be empty at first.
- An error your app's SDK filters out (`ignoreErrors`, `beforeSend`, `sampleRate`) never reaches Sentry, so the link will not show it.
- WebSocket messages carry no trace header.
- The link searches the newest 20 trace ids over the last 14 days.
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
