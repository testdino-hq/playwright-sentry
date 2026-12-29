# Security

## Reporting a problem

Please report security problems privately, through **Security → Report a vulnerability** on this repository. Do not open a public issue.

Include what you found, how to reproduce it, and which version you used.

## What this package handles

It runs inside your tests and reads the requests your test's own browser makes. It keeps trace ids, HTTP methods, URL paths and status codes. It does not keep query strings, bodies, headers or cookies, and it makes no network calls. A path is kept as it is, so an id or token in the path itself, like `/reset/<token>`, is kept too. When the page crashes, the first line of the error message is kept, cut to 200 characters, so personal data in an error message is kept too.

The report for AI agents (`sentry-report.md`) also holds Playwright's error message, which can contain text from the page or a value the test compared. URL query strings, fragments and user names, and the request headers Playwright logs for a failed API call, are taken out first. The text comes from the app under test, so the report keeps it inside code blocks, tells the agent to treat it as data, and puts only checked trace ids and organization names in commands. This lowers the risk of a page misleading an agent, but cannot remove it.

A report is especially useful if you find a way for anything else to end up in `testdino-sentry.json`, for a header, cookie or query string to end up in `sentry-report.md`, or for app text to escape its code block in the report.
