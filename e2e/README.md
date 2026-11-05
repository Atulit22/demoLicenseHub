# Browser checks (checkout)

`npm run e2e:checkout` drives the real checkout in a real browser and verifies the result in the database: sign-in gate and basket merge,
tax preview, consent gating, pay, licence ready, cancel at the provider, declined card and retry, triple-click (one order, one payment),
a price that moves, and a stock-out. 21 checks.

It needs **no new dependency**: `cdp.mjs` is a ~80-line Chrome DevTools Protocol driver over Node's built-in `WebSocket` and a locally
installed Edge or Chrome (`E2E_BROWSER` = path to the executable; default is Edge on Windows).

This is a stop-gap until Playwright is adopted (backlog K1; adding a dependency needs sign-off). Treat it as the specification of what
the Playwright suite must cover.

## Running it

It must run against a **throw-away database that has been through `npm run db:fixtures`**, because it creates orders and consumes keys.

```bash
# 1. a fresh local database: migrate, seed, fixtures (db:dev's database is fine if you do not mind the orders it will create)
npm run db:migrate && npm run db:seed && npm run db:fixtures

# 2. the app, with ordering open and the fake provider (db:fixtures appended the settings to .env.local)
npm run dev                       # http://localhost:3000

# 3. the checks
E2E_BASE=http://localhost:3000 E2E_DB_URL=$DATABASE_URL npm run e2e:checkout
```

`E2E_DB_URL` is used to assert database state and to move a price / remove stock mid-run; never point it at anything but a disposable database.
On a failure it prints the page text and console, and writes `e2e-fail.png`.
