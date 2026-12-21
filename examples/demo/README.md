# Dino Store demo

A small store with 1 real bug, built on the real Sentry browser and Node SDKs.

```bash
npm run demo        # from the repo root
```

2 tests run. The order to Germany passes. The order to India fails, and Playwright can only tell you this:

```
Expected substring: "Order confirmed"
Received string:    "Something went wrong. Please try again."
```

The network log adds a `500 Internal Server Error` with no detail. The reason is in Sentry: the store ships to India, but `tax.mjs` has no tax rate for it, so `calculateTax` throws.

After the run, the summary shows which request failed behind the test:

```
Sentry: 1 failed test recorded

  ┌────────────────────────────────────────────────────────────────┬─────────────────────────┬────────┐
  │   Test                                                         │ What the test saw       │ Sentry │
  ├────────────────────────────────────────────────────────────────┼─────────────────────────┼────────┤
  │ ✘ checkout.spec.ts:17 › a customer in India can place an order │ 500  POST /api/checkout │ –      │
  └────────────────────────────────────────────────────────────────┴─────────────────────────┴────────┘

  A link means the test saw a server error or a page crash: open it to see the app error in Sentry.
  No link means no crash the test could see: check the test, or the page's content.

  Set sentryOrg in your Playwright config's `use` to get a link to each test's Sentry errors.
```

The Sentry column shows `–` because the demo has no Sentry project to link to. To get the link, use your own.

## With your own Sentry project

```bash
SENTRY_DSN="https://...@....ingest.sentry.io/..." SENTRY_ORG="your-org-slug" npm run demo
```

The errors now go to your project, and the Sentry column gets a link:

```
  │ ✘ checkout.spec.ts:17 › a customer in India can place an order │ 500  POST /api/checkout │ Open in Sentry │
```

Open the link. Sentry shows 2 errors for that trace: the frontend's `Checkout failed: server answered 500`, and the cause, a `TypeError` in `calculateTax`.

Without `SENTRY_DSN`, the errors go to a stand-in inside the demo server, so nothing leaves your machine.

The TestDino name and logo are trademarks of TestDino and are not covered by this repository's MIT license.
