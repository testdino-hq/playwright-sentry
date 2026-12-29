# How it works

## The idea

Sentry's SDK gives every page load and navigation a **trace id**. It sends that id in a `sentry-trace` header on the requests your app makes, and it stamps the same id on every error it reports, in the browser and on the backend. So if you know the trace ids a test touched, you can ask Sentry for the errors that carry them.

The fixture collects those ids. It runs inside your Playwright test, watches only the test's own browser contexts and API calls, and writes the ids to a file when the test fails.

## Where the trace ids come from

```mermaid
flowchart LR
    subgraph test["One Playwright test"]
        P["Pages the test opens"]
        R["Calls made with the<br/>request fixture"]
    end

    P -- "API call with a<br/>sentry-trace header" --> C1["calls: trace id,<br/>method, path, status"]
    P -- "Upload from the Sentry SDK<br/>(envelope, tunnel routes too)" --> C2["pageTraces: trace id"]
    P -- "Page that failed on the server,<br/>read from its sentry-trace meta tag" --> C1
    P -- "Server error with no<br/>valid sentry-trace header" --> C3["untraced: method,<br/>path, status"]
    P -- "Error the page threw, or an<br/>exception it logged" --> C4["pageErrors: first line"]
    R -- "The fixture adds a fresh<br/>sentry-trace header" --> C1

    C1 --> N["testdino-sentry.json<br/>attached to the failed test"]
    C2 --> N
    C3 --> N
    C4 --> N
    N -- "a call failed<br/>or the page crashed" --> L["Sentry search link"]
    N --> S["Terminal summary"]
    N --> M["sentry-report.md<br/>for AI agents"]
```

| Source                                                                       | What is read                                         | Why                                                                                                                   |
| :--------------------------------------------------------------------------- | :--------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| A request with a `sentry-trace` header                                       | The trace id, method, path and later the status      | The main case: an API call your app made                                                                              |
| A POST whose first line is a Sentry envelope header                          | Only the trace id in that header                     | A crash on a page that made no API call. Works through a `tunnel` route, since the body is checked, not the URL       |
| A page that answered 5xx                                                     | The `sentry-trace` meta tag in its `<head>`          | A browser sends no trace header for a page load, so a server-rendered error is found by the tag the server SDK writes |
| A 5xx call with no `sentry-trace` header                                     | Method, path, status                                 | Nothing to ask Sentry. It shows a setup gap instead of blaming the test                                               |
| A call made with `request`                                                   | The trace id the fixture itself generated            | An API test has no browser SDK, so the fixture adds the header                                                        |
| An error the page threw, or a `console.error` that starts with an error name | The first line of the message, cut to 200 characters | Tells a frontend crash from a test problem. React error boundaries log a crash instead of throwing it                 |

## When things happen

```mermaid
sequenceDiagram
    participant PW as Playwright
    participant F as Fixture
    participant D as Disk

    PW->>F: test starts
    F->>F: start a recorder, listen to the test's contexts
    Note over F: requests and responses are noted in memory
    PW->>F: test body ends
    PW->>PW: contexts close (the SDK flushes its last uploads)
    F->>F: stop listening
    alt the test passed
        F-->>PW: attach nothing
    else the test failed
        F->>D: write testdino-sentry.json
        F-->>PW: attach the file, and a Sentry link if sentryOrg is set and a call failed or the page crashed
    end
    PW->>PW: after the run, the reporter prints the summary and writes sentry-report.md
```

The recorder is torn down after the test's contexts close. The Sentry SDK often sends its last upload as the page unloads, and that upload carries the trace id of the crash.

## What the fixture does not do

- It does not call Sentry. It has no token and no network code.
- It does not decide whether a failure is an app bug. It shows which requests failed and links to Sentry.
- It does not record passing tests.

## The file

```json
{
  "v": 1,
  "calls": [
    { "traceId": "116bb73f114343d18f2e0da2db61a279", "method": "POST", "path": "/api/checkout", "status": 500 }
  ],
  "pageTraces": ["116bb73f114343d18f2e0da2db61a279"],
  "untraced": [{ "method": "GET", "path": "/api/orders", "status": 502 }]
}
```

`status` is `null` when no response arrived before the test ended. `untraced` and `pageErrors` are left out when empty. The full rules are in the [schema](../schema/testdino-sentry.v1.schema.json).

Any tool can read this file. The version number changes only if a reader of version 1 would misread the new format.
