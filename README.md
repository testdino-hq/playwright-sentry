<div align="center">
<pre>
██████╗ ██╗      █████╗ ██╗   ██╗██╗    ██╗██████╗ ██╗ ██████╗ ██╗  ██╗████████╗
██╔══██╗██║     ██╔══██╗╚██╗ ██╔╝██║    ██║██╔══██╗██║██╔════╝ ██║  ██║╚══██╔══╝
██████╔╝██║     ███████║ ╚████╔╝ ██║ █╗ ██║██████╔╝██║██║  ███╗███████║   ██║&nbsp;&nbsp;&nbsp;
██╔═══╝ ██║     ██╔══██║  ╚██╔╝  ██║███╗██║██╔══██╗██║██║   ██║██╔══██║   ██║&nbsp;&nbsp;&nbsp;
██║     ███████╗██║  ██║   ██║   ╚███╔███╔╝██║  ██║██║╚██████╔╝██║  ██║   ██║&nbsp;&nbsp;&nbsp;
╚═╝     ╚══════╝╚═╝  ╚═╝   ╚═╝    ╚══╝╚══╝ ╚═╝  ╚═╝╚═╝ ╚═════╝ ╚═╝  ╚═╝   ╚═╝&nbsp;&nbsp;&nbsp;
&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
              ███████╗███████╗███╗   ██╗████████╗██████╗ ██╗   ██╗&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
              ██╔════╝██╔════╝████╗  ██║╚══██╔══╝██╔══██╗╚██╗ ██╔╝&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
              ███████╗█████╗  ██╔██╗ ██║   ██║   ██████╔╝ ╚████╔╝&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
              ╚════██║██╔══╝  ██║╚██╗██║   ██║   ██╔══██╗  ╚██╔╝&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
              ███████║███████╗██║ ╚████║   ██║   ██║  ██║   ██║&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
              ╚══════╝╚══════╝╚═╝  ╚═══╝   ╚═╝   ╚═╝  ╚═╝   ╚═╝&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</pre>
</div>

<h3 align="center">Your Playwright test failed. Did the app break, or did the test?</h3>

<p align="center">
  If your app uses Sentry, the answer is usually already there. This package connects the two: when a test fails, it shows what went wrong on the server or the page, and gives you a link that opens Sentry on exactly those errors.
</p>

<br />

![A full Playwright run on a demo store. When it ends, the summary table lists each failed test with what it saw and an Open in Sentry link, then the Sentry CLI lists the app errors behind the run.](docs/demo.gif)

## Prerequisites

- Node.js 20 or newer, and `@playwright/test` 1.52 or newer.
- Your app uses Sentry, with tracing turned on in the browser SDK. A low sample rate is fine:

  ```ts
  Sentry.init({
    dsn: '...',
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: 0.1,
  });
  ```

- Your Sentry organization slug: the `your-org` in `your-org.sentry.io`.

If your API is on a different domain from your app, also add your API's address to `tracePropagationTargets` in `Sentry.init`, and allow the `sentry-trace` and `baggage` headers in your API's CORS settings.

## Setup

1. Install it:

   ```bash
   npm install --save-dev @testdino/playwright-sentry
   ```

2. In your spec files, import `test` from this package instead of `@playwright/test`:

   ```ts
   import { test, expect } from '@testdino/playwright-sentry';
   ```

3. Add the reporter and your Sentry organization to `playwright.config.ts`:

   ```ts
   import { defineConfig } from '@playwright/test';
   import type { SentryOptions } from '@testdino/playwright-sentry';

   export default defineConfig<SentryOptions>({
     reporter: [['list'], ['@testdino/playwright-sentry/reporter']],
     use: {
       sentryOrg: 'your-org-slug', // the "acme" in acme.sentry.io
     },
   });
   ```

That's it. Run `npx playwright test` as usual.

## What you'll see

A customer in India tries to place an order, and the test fails. Playwright only tells you what the page showed:

```
Expected substring: "Order confirmed"
Received string:    "Something went wrong. Please try again."
```

After the run, this package prints which request failed, with a link to Sentry:

```
Sentry: 1 failed test recorded

  ┌────────────────────────────────────────────────────────────────┬─────────────────────────┬────────────────┐
  │   Test                                                         │ What the test saw       │ Sentry         │
  ├────────────────────────────────────────────────────────────────┼─────────────────────────┼────────────────┤
  │ ✘ checkout.spec.ts:17 › a customer in India can place an order │ 500  POST /api/checkout │ Open in Sentry │
  └────────────────────────────────────────────────────────────────┴─────────────────────────┴────────────────┘
```

The link opens the real error in Sentry:

```
TypeError: Cannot destructure property 'rate' of 'TAX_RATES[country]' as it is undefined.
  at calculateTax (tax.mjs:7)
```

The store ships to India, but nobody added a tax rate for it. The test was right; the app was broken.

It also writes a report you can hand to an AI agent: see [Give the failures to your AI agent](#give-the-failures-to-your-ai-agent).

The same link and a small `testdino-sentry.json` file are attached to the failed test in Playwright's HTML report. Passing tests get nothing.

## Reading the results

Failed tests are listed with the most likely app errors first:

| What the test saw          | What it means                                                             | Link |
| :------------------------- | :------------------------------------------------------------------------ | :--- |
| `500  POST /api/checkout`  | The server failed. Most likely an app bug                                 | Yes  |
| `Page error: TypeError: …` | The page crashed in the browser. Most likely an app bug                   | Yes  |
| `no answer  GET /api/me`   | No response came. The app may have hung, or the test ended first          | Yes  |
| `401  POST /api/orders`    | The server refused the request. Check what the test sent                  | No   |
| `No server or page error`  | Nothing crashed that the test could see. Check the test itself            | No   |
| `No traced requests`       | Your app sent nothing to match. Check the [prerequisites](#prerequisites) | No   |

In a terminal, "Open in Sentry" is a clickable link. In CI, the full links are printed under the table.

A link can sometimes open an empty search. The [guide](docs/guide.md#when-a-link-finds-nothing) explains why and how to fix it.

## Give the failures to your AI agent

After a run with failures, the package writes `test-results/sentry-report.md`. Tell your agent:

> Read test-results/sentry-report.md and find the cause of each failure.

The report groups the failed tests by what they saw, so 1,000 tests that failed on the same request are 1 section, not 1,000. Each section has the Sentry search that finds the error. The agent runs it with your own Sentry access, through the [Sentry CLI](https://cli.sentry.dev) or Sentry's MCP server.

To move the report or turn it off, see the [guide](docs/guide.md#the-report-for-ai-agents).

## How it works, in short

Sentry gives each page load an id, called a trace id, and puts it on every request your app makes and every error it reports. While a test runs, this package notes the trace ids it sees. When the test fails, it saves them and builds a Sentry search for them.

It never calls Sentry and sends nothing anywhere. It saves trace ids, the method, path and status of each request, and the first line of any page crash. It never saves query strings, request or response bodies, headers or cookies. The report for AI agents also has Playwright's error message, with URL query strings and logged request headers taken out. Details: [what is recorded](docs/guide.md#what-is-recorded) and [how it works](docs/how-it-works.md).

## Try the demo

The repo has a small store with one real bug. It needs no Sentry account:

```bash
git clone https://github.com/testdino-hq/playwright-sentry.git
cd playwright-sentry
npm install
npx playwright install chromium
npm run demo
```

See [examples/demo](examples/demo) to send its errors to your own Sentry.

## More

The [guide](docs/guide.md) covers:

- [Using it with your own fixtures](docs/guide.md#your-own-fixtures)
- [API tests, and APIs on other hosts](docs/guide.md#api-tests)
- [Persistent contexts, Electron and `request.newContext()`](docs/guide.md#contexts-the-test-does-not-create)
- [Self-hosted Sentry](docs/guide.md#self-hosted-sentry)
- [When a link finds nothing](docs/guide.md#when-a-link-finds-nothing)
- [All errors behind a run, in one list](docs/guide.md#all-errors-behind-a-run)
- [The report for AI agents](docs/guide.md#the-report-for-ai-agents)
- [What is recorded](docs/guide.md#what-is-recorded)
- [Limits](docs/guide.md#limits)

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

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).

Playwright is a trademark of Microsoft Corporation. Sentry is a registered trademark of Functional Software, Inc. This project is not affiliated with or endorsed by Microsoft or Sentry.
