# Contributing

Thanks for helping.

## Before you open a pull request

- **Open an issue first** for anything beyond a typo or a small fix, and wait for a maintainer to say it is wanted. This saves you from writing something that cannot be merged.
- **AI-written pull requests are welcome only for an accepted issue**, and you must have run and understood the change yourself. Unrequested, unreviewed generated pull requests are closed.
- The file format in `schema/` is a contract with other tools. Changes to it need an issue and a version plan.

## Running the checks

```bash
npm install
npm run lint && npm run format:check && npm run typecheck
npm test
npm run build && npm run test:e2e
```

`npm run test:e2e` needs a browser: run `npx playwright install chromium` once, or set `PW_CHANNEL=chrome`.

## What a good change includes

- A test that fails without the change.
- No new runtime dependency. `@playwright/test` must stay a peer dependency, because a second copy of Playwright breaks test runs.
- Nothing that records query strings, bodies, headers or cookies.
