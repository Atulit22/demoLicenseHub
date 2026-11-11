# Browser checks (checkout, licence reveal, administrator view)

`npm run e2e:checkout` drives the real storefront and the real administration console in two separate real browsers (Edge or Chrome over the
DevTools Protocol) and verifies what they show **against the database**. It needs no new dependency: `cdp.mjs` is a small Chrome DevTools
Protocol driver over Node's built-in `WebSocket`. It is a stop-gap until Playwright is adopted (backlog K1); treat it as the specification
of what that suite must cover.

## What it verifies (124 checks; every one compares an observed value with an expected one and can fail)

| Scenario | What is checked |
|---|---|
| S0 | Preflight: the database is disposable and empty; the fixtures are as documented. |
| S1 | A signed-out visitor's basket is a **server cart**; the sign-in gate; there is no Place order button; the cart is **merged** into the customer's cart on sign-in. |
| S2 | Tax preview (49.00 + 9.80 = 58.80); consent wording equals `src/lib/legal.ts`; Place order stays disabled until **both** boxes are ticked; the order, line snapshot, payment, consent versions/timestamps/keyed hash and the one held key are exactly what the database says; return page names the order and the amount; the order is paid and fulfilled; the queued email goes to the customer and **contains no key**. |
| S3 | Cancelling at the provider: the return names the abandoned order; the basket and cart come back; the order stays `payment_pending`. |
| S4 | A declined card: order and payment are `failed`; the held key is **released**; "Try again" restores the basket. |
| S5 | Three rapid clicks: exactly one order, one payment, one held key. |
| S6 | A price that moved: no order at the old price; Place order blocked until accepted; server price and totals (59.00 + 11.80 = 70.80); the cart line is re-priced. |
| S7 | A stock-out: specific message; no order of any kind left behind. |
| S8 | **Customer**: every own order is listed; the paid order's card; licence "Ready" before and "Delivered" after the reveal; the **revealed key equals the key independently decrypted from the inventory row assigned to that order** (the test re-implements the documented AES-256-GCM format, it does not call the application's decrypt); Copy hands exactly the key to the clipboard API **and** the system clipboard holds it; Hide removes it from the page; after a reload the key is not in the page; a repeat reveal returns the same key and no second key is assigned; every reveal is audited. **Other people**: a second customer and an anonymous visitor are refused (404/401) and the responses do not contain the key; the refused attempt is logged; the customer's session is refused by the administrator API (403) and redirected from `/admin`. |
| S9 | **Administrator** (separate browser profile): signs in; finds the order by searching its number; the order page shows Payment: Paid / Fulfilment: Fulfilled, the totals, SKU, customer, the consent versions, "1 live / 1 revealed", the payment; **every** order's statuses on the admin page match the database; the licence assignment list and licence key page show the key as Delivered, **masked**, with the order in its history; the **plaintext key and its ciphertext appear nowhere** (pages, HTML, four admin API responses); the administrator's session cannot use the customer reveal endpoint. |

The script prints `SKIP` for anything this environment could not verify; a skip is never counted as a pass.

## Second suite: `npm run e2e:features` (29 checks)

Run it right after `e2e:checkout`, on the same throw-away database and server (same `E2E_BASE` / `E2E_DB_URL`). Like the first suite it needs a fresh database each time (it creates the code `E2ESAVE10`, which a second run would find already taken). It covers what the
first suite does not: an administrator creates a discount code in the console (F1); the customer is refused an unknown code, applies the
real one and pays the discounted total, which is stored with the redemption and an invoice number (F2); the customer downloads the PDF
invoice and is refused someone else's (F3); a refund request through Account > Support (F4); the administrator finds it in the support
queue and declines it, the customer is emailed and reads the note, no refund is made (F5); the sales report and CSV agree with the database
(F6); business settings are saved (F7); seven storefront and account pages fit a 390px phone screen without sideways scrolling (F8).
Approving a refund request, and the Stripe and SMTP paths, are covered by integration tests (`src/server/services/*.integration.ts`).

## What it does NOT verify (be honest about this when reporting)

* **Real payments.** Only the development fake provider is exercised: no webhooks signed by a real provider, no 3-D Secure, no refund at a provider, no dispute.
* **Real email delivery.** The queued email's recipient and content are checked in the outbox; nothing is sent or received (no provider is configured).
* **Administrator two-step verification.** `next dev` does not require it (it is mandatory in production), so the sign-in here has no second factor. It is covered by integration tests only.
* **Browsers other than Edge/Chrome, mobile widths, accessibility, performance, and the production build** (the fake provider is refused in production by design, so this journey cannot run against `next start`).
* **Admin actions that change data** (retry fulfilment, refunds, cancellation, price edits, key import) and the refund/exception screens.
* **Concurrency across many buyers** (backlog K2), and **the stale-payment / reservation-expiry jobs** (integration-tested).

## Running it: only against a throw-away database

The script **refuses to run** unless the database name contains `throwaway`, `e2e` or `test`, and the database holds no orders, payments,
assignments or customers other than the fixture customer. It creates orders, consumes and invalidates keys and moves a price, so never point
`E2E_DB_URL` at anything you care about. Create a fresh database each run.

```bash
# 1. a fresh, EMPTY database (not your dev database), migrated, seeded and given the fixtures
DATABASE_URL=postgresql://…/throwaway npm run db:migrate && npm run db:seed && npm run db:fixtures

# 2. the app against it, with the settings given in the environment (process settings win over .env.local, which is never read or written)
#    COMMERCE_ENABLED=true PAYMENT_PROVIDER=fake PAYMENT_SECRET_KEY=… PAYMENT_WEBHOOK_SECRET=… TAX_RULES_JSON=<the fixture XX rules>
#    ENCRYPTION_KEY=<32 random bytes, base64>  NEXT_PUBLIC_SITE_URL=http://localhost:3217  DATABASE_URL=<the throw-away database>
npx next dev --webpack -p 3217

# 3. the checks. E2E_ENCRYPTION_KEY must be the SAME key as the server's: it is how the test decrypts the allocated key independently.
E2E_BASE=http://localhost:3217 E2E_DB_URL=$DATABASE_URL E2E_ENCRYPTION_KEY=$ENCRYPTION_KEY npm run e2e:checkout
```

Set `E2E_MIN_CHECKS=124` to make the run fail if fewer checks than expected ran (a scenario silently skipped). `E2E_BROWSER` is the path
to Edge or Chrome (default: Edge on Windows). On a failure the script prints the page text and console and writes `e2e-fail.png`.

### Use `next dev --webpack`, not the default `next dev`

With Turbopack, a freshly started dev server made the automated browser's pages reload themselves in a loop (the page's
`performance.now()` kept resetting, "Add to basket" never became usable) for minutes after a fresh start. Webpack's dev server is stable.
This is a property of the dev server's hot reloading, not of the application; the same journey is checked either way.

### After running it, clear the dev build output before `npm run typecheck`

`next dev` writes generated route types under `.next/dev/types` (git-ignored). `tsc` picks them up and reports 26 errors in files nobody wrote
(`ParamCheck<RouteContext>`). They are not caused by the application or by this suite; delete the folder (`rm -rf .next/dev`) before type-checking.
CI never runs `next dev`, so it is unaffected.

## In CI

`.github/workflows/ci.yml` job **browser** runs both suites on every push and pull request: a PostgreSQL 18 service container with a database named
`licensehub_e2e_throwaway`, migrations + seed + fixtures, `next dev --webpack`, Google Chrome, the fake payment provider and a per-run
`ENCRYPTION_KEY`. No repository secret is used. `E2E_MIN_CHECKS` is 124 for checkout and 29 for features (`e2e:features` honours it too), so a
scenario that silently stops running fails the job. On failure `e2e-fail.png` and the server log are uploaded as the `browser-failure` artifact.
`E2E_BROWSER_ARGS` passes extra browser flags (space separated, opt-in); CI sets `--no-sandbox` because GitHub's Ubuntu images block the
unprivileged user namespaces Chrome's sandbox needs. Nothing outside CI sets it.

## Proving the suite can fail

On 5 Nov 2026 three faults were injected into the application source one after another in one run (customer sees a lower-cased key; the
admin order page labels fulfilment with the payment status; the checkout Total shows the subtotal) and the suite failed 12 checks, each
attributable to exactly one fault (S2/S6 totals; S8 key equality, format, Copy, clipboard and reveal-again; S9 fulfilment status and four
per-order comparisons). The faults were then reverted and the suite passed 124/124 again. Repeat that kind of check when changing the suite.
