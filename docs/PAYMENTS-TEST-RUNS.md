# Payment test runs: T10 (Stripe test mode) and T11 (PayPal sandbox)

Rule for both: **no real money**. Stripe `sk_test_` keys only; PayPal `PAYPAL_ENVIRONMENT=sandbox` only; a **disposable** database; `deploy`/production untouched.
Credentials come from the owner's local environment (`.env.local`, git-ignored) and are never pasted into chat, committed or put in this file.

## Status (update after each run)

| Run | Status | Date | Run by | Result |
|---|---|---|---|---|
| T10 Stripe test mode | **NOT RUN**: no Stripe test key was available (`PAYMENT_PROVIDER=fake`, placeholder keys) | none | none | none |
| T11 PayPal sandbox | **NOT RUN**: no `PAYPAL_*` sandbox credentials were available | none | none | none |

What HAS been run (2026-12-11), without any provider account: unit tests of both adapters against recorded request/response shapes, and integration tests of the
whole shop (handlers, jobs, admin API, real PostgreSQL) against stateful Stripe and PayPal stand-ins. That proves this code's behaviour **given** the documented
provider behaviour. It cannot prove the provider's real behaviour (payload shapes, sandbox decline triggers, webhook timing, dashboard settings, CSP needs).

## 1. Prepare (both)

1. Disposable database: `npm run db:dev` (or an empty PostgreSQL), `npm run db:migrate`; seed with `npm run db:seed` (or `npm run db:seed-demo`) as needed;
   import a few test keys under Admin > Licences. Never point at a database with real data.
2. Put the credentials in `.env.local`:
   - Stripe: `PAYMENT_SECRET_KEY=sk_test_...`, `PAYMENT_WEBHOOK_SECRET=whsec_...` (from `stripe listen` or a test-mode Dashboard endpoint), and `PAYMENT_PROVIDERS=stripe` (or `stripe,paypal`).
   - PayPal: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_ENVIRONMENT=sandbox`, and `paypal` in `PAYMENT_PROVIDERS`.
   - Also `COMMERCE_ENABLED=true`, `NEXT_PUBLIC_SITE_URL`, `ENCRYPTION_KEY`, `TAX_RULES_JSON`. Do not set `FULFILMENT_MODE` (it no longer exists; any value is refused). The run must prove nothing is delivered before staff select a key and approve.
3. Preflight (read-only, prints no secret, refuses live keys):

   ```
   npm run payments:preflight -- --offline   # formats and test-only rules, no network
   npm run payments:preflight                # also authenticates: Stripe GET /v1/balance (livemode must be false); PayPal sandbox OAuth token
   ```

   Exit 0 = ready, 1 = something wrong (a FAIL line says what), 3 = no credentials supplied yet.
4. `npm run deploy:check-env -- --mode staging` must show no FAIL.
5. Start the site (`npm run dev`), register the webhook endpoints: Stripe `https://<public-url>/api/payments/webhook/stripe` (or `stripe listen --forward-to localhost:3000/api/payments/webhook/stripe`), PayPal `.../api/payments/webhook/paypal` with the 12 events in `docs/PAYMENTS-PAYPAL.md`.

## 2. T10: Stripe test-mode checklist

Use Stripe's documented test cards (success `4242 4242 4242 4242`, decline `4000 0000 0000 0002`, 3-D Secure `4000 0025 0000 3155`; verify against Stripe's current testing page).

| # | Do | Expect |
|---|---|---|
| 1 | Pay with the success card | Webhook 200. Order **paid, unfulfilled**; no key shown to the customer; "payment received" email; payment intent id on the order in Admin. |
| 2 | Admin > Orders > the order > tick the key for each line > Approve and deliver licences | Approve is disabled until the exact quantity is ticked. Selected key assigned once with staff name, key and time recorded, order fulfilled, "licence ready" email, audit entry `order.fulfil`. Approve again: no second key. API call without `keys`: 422, nothing changes. |
| 3 | Pay with the decline card | Order failed, key back in stock, nothing paid. |
| 4 | Close the Stripe page without paying; wait for expiry (or `stripe` CLI) | Order and key released; no payment. |
| 5 | Resend an already delivered event from the Dashboard / `stripe events resend` | 200 duplicate; nothing changes; one email only. |
| 6 | Partial refund from Admin, then the rest | Order partially_refunded then refunded; refund webhooks recorded once. If the order was never approved, the held key returns to stock. |
| 7 | Refund from the Stripe Dashboard | Provider case raised in Admin; the ledger is not changed behind your back. |
| 8 | Two browsers buy the last key at once | One order succeeds, the other is refused; stock never negative. |
| 9 | Run `reconcilePayments` (Admin > Jobs) | No mismatch; payment intent ids stored. |
| 10 | Stripe still works next to PayPal (`PAYMENT_PROVIDERS=stripe,paypal`) | Card checkout unchanged; refunds route to the provider on each payment. |

## 3. T11: PayPal sandbox checklist

`docs/PAYMENTS-PAYPAL.md` section 4 (12 steps). Use PayPal sandbox buyer accounts only.

## 4. What to record after a run

Fill in the status table at the top: date, who ran it, which checklist rows passed, and for any row that did not match "Expect": the row, what happened, and the
order number (never a secret). Any difference in a provider's real payload from what the adapter assumes is a **bug to fix before launch**, not a note.
