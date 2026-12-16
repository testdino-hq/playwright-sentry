# Security

## Reporting a problem

Please report security problems privately, through **Security → Report a vulnerability** on this repository. Do not open a public issue.

Include what you found, how to reproduce it, and which version you used.

## What this package handles

It runs inside your tests and reads the requests your test's own browser makes. It keeps trace ids, HTTP methods, URL paths and status codes. It does not keep query strings, bodies, headers or cookies, and it makes no network calls.

A report is especially useful if you find a way for anything else to end up in `testdino-sentry.json`.
