# Changelog

## 0.1.0 (unreleased)

- The recorder fixture: `test`, `expect`, `recordSentry`, and the `sentryOrg`, `sentryUrl` and `sentryTraceTargets` options.
- A Sentry link on a failed test only when it saw evidence: a request that failed with a server error or got no answer, or a page crash. A test with nothing to see gets no link, so a link rarely opens an empty search.
- Page crashes recorded: errors the page throws, and exceptions it logs with `console.error` (as React error boundaries do). First line only, cut to 200 characters, at most 10 per test.
- A reporter that prints a table of the failed tests: what each one saw, and an "Open in Sentry" link in the same row. Server errors and page crashes come first. In a terminal the link is clickable; in CI or a file, the full links are listed under the table (`FORCE_HYPERLINK` chooses). It also lists calls that carried no trace header, with advice per case.
- A JSON schema for `testdino-sentry.json` version 1, with examples. The note holds the test's trace ids, its failed and untraced calls, and its page errors.
- Works with Node 20 or later and Playwright 1.52 or later.
- A demo store with an injected bug, on the real Sentry browser and Node SDKs.
