# Changelog

## 0.1.0 (unreleased)

- The recorder fixture: `test`, `expect`, `recordSentry`, and the `sentryOrg`, `sentryUrl` and `sentryTraceTargets` options.
- A reporter that prints the failed requests each failed test saw, its Sentry link, and calls that carried no trace header.
- A JSON schema for `testdino-sentry.json` version 1, with examples.
- A demo store with an injected bug, on the real Sentry browser and Node SDKs.
