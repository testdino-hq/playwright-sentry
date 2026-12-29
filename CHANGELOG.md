# Changelog

## 0.3.0 (2026-12-29)

Added:

- A Markdown report for AI agents, `sentry-report.md` in Playwright's output folder, written after a run with failures. It groups the failed tests by what they saw and gives the Sentry search for each group. The reporter's `markdownReport` option moves it, or turns it off with `false`. It holds Playwright's error messages, which can contain text from the page; URL query strings and logged request headers are taken out.

Fixed:

- A test that Playwright stopped early, on `maxFailures` or Ctrl-C, is no longer listed as failed.

## 0.2.0 (2026-12-21)

Added:

- `SentryOptions` is exported, so `defineConfig<SentryOptions>({ use: { sentryOrg } })` type-checks. The README's setup failed `tsc` before.
- `recordSentry(api, { baseURL })`: a relative call on a wrapped `request.newContext({ baseURL })` is traced and recorded. Before, it got no header and no record.
- `sentryOrg` also takes `acme.sentry.io` or `https://acme.sentry.io`. A value that is no org slug prints one warning instead of silently giving no links.
- With more than one project, each row in the summary starts with its project's name, like `[firefox]`.

Fixed:

- `sentryTraceTargets` adds hosts to your `baseURL`'s origin. Before, setting it replaced the `baseURL`, so the app's own API calls lost their header.
- A logged `Error: …` with no type name, and React 19's error log (which starts with a format string), are recorded as page crashes.
- A string target is matched by protocol, host and path, so `https://api.example.com:x@evil.example` no longer matches `https://api.example.com`.
- Terminal control characters are removed from page errors and titles, so a page can't move the cursor or fake a link in the summary.
- When a test makes more calls than the caps allow, the calls that failed are kept over the ones that succeeded.
- A lowercase method from `fetch(url, { method: 'patch' })` is recorded in upper case, as the schema requires.
- A note the reporter can't read (another version, or a hand-edited file) shows as unreadable instead of crashing the summary.
- The summary's legend no longer says "no crash" under a row that shows a server error.
- A test folder whose name starts like `rootDir` is shown whole.

## 0.1.0 (2026-12-21)

- The recorder fixture: `test`, `expect`, `recordSentry`, and the `sentryOrg`, `sentryUrl` and `sentryTraceTargets` options.
- A Sentry link on a failed test only when it saw evidence: a request that failed with a server error or got no answer, or a page crash. A test with nothing to see gets no link, so a link rarely opens an empty search.
- Page crashes recorded: errors the page throws, and exceptions it logs with `console.error` (as React error boundaries do). First line only, cut to 200 characters, at most 10 per test.
- A reporter that prints a table of the failed tests: what each one saw, and an "Open in Sentry" link in the same row. Server errors and page crashes come first. In a terminal the link is clickable; in CI or a file, the full links are listed under the table (`FORCE_HYPERLINK` chooses). It also lists calls that carried no trace header, with advice per case.
- A JSON schema for `testdino-sentry.json` version 1, with examples. The note holds the test's trace ids, its failed and untraced calls, and its page errors.
- Works with Node 20 or later and Playwright 1.52 or later.
- A demo store with an injected bug, on the real Sentry browser and Node SDKs.
