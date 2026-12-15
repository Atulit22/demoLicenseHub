# Remaining blockers for production payment acceptance (2026-12-15)

`COMMERCE_ENABLED` stays `false`. Nothing here is deployed or pushed.

## Credentials required (never put in git or chat; set in Vercel and, for local tests, git-ignored `.env.development.local`)

| Variable | What / where from | Notes |
|---|---|---|
| `PAYMENT_SECRET_KEY` | Stripe secret `sk_test_...` then `sk_live_...` (or restricted `rk_`) | Test and live are separate |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_...` of the endpoint `https://<site>/api/payments/webhook/stripe` | Created after the endpoint exists; `stripe listen` gives a different one |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | developer.paypal.com > Apps & Credentials (sandbox app, later live app) | Secret is server only |
| `PAYPAL_WEBHOOK_ID` | Webhook registered for `https://<site>/api/payments/webhook/paypal` | 12 events: docs/PRELAUNCH-INTEGRATION.md |
| `PAYPAL_ENVIRONMENT` | `sandbox` or `live` | Must match the app |
| `PAYPAL_MERCHANT_ID` (new, optional, recommended for live) | PayPal Business > Account settings > Business information | Enables payee verification |
| `PAYMENT_PROVIDERS` | `stripe`, `paypal` or `stripe,paypal` | |
| `SMTP_URL`, `MAIL_FROM`, `ORDER_NOTIFY_EMAIL`, `OPS_ALERT_EMAIL` | the client's SMTP provider | Payment emails are not sent without it |

## Manual steps to finish payment testing
The ordered procedure, exact configuration and the new `npm run paypal:payee-check` are in `docs/SANDBOX-RUNBOOK.md`.

1. Stripe test mode: add the webhook endpoint with the 12 events, set the two Stripe variables on a staging deployment, run docs/PAYMENTS-STRIPE.md section 3 (success, decline, expiry, resend event, refund).
2. PayPal sandbox: create buyer and merchant sandbox accounts, add the webhook, set the four variables plus `PAYPAL_MERCHANT_ID`, run docs/PAYMENTS-PAYPAL.md section 4. **Confirm the sandbox order response carries `payee.merchant_id`**; if it does, the payee check can be tightened to also refuse a missing payee.
3. Record results in docs/PAYMENTS-TEST-RUNS.md. Only then consider live keys.

## Blockers to accepting real payments

| Blocker | Status |
|---|---|
| Real Stripe and PayPal test runs | REQUIRES CREDENTIALS |
| Stripe live account verified, PayPal Business account able to receive USD | REQUIRES CREDENTIALS |
| Final production domain (webhook URLs depend on it) | BLOCKED on client |
| Email delivery for payment notices, plus a job scheduler (GitHub workflow only runs from the default branch) | BLOCKED on SMTP and scheduler decision |
| Signed supplier resale agreement confirmed by an authorised person (products are not orderable until then) | BLOCKED on client; untouched here |
| VAT status and tax rules, seller legal details, tax-invoice format (AED amounts, exchange rate for USD sales) | BLOCKED on client and UAE tax adviser |
| Content-Security-Policy still report-only | NOT ENFORCED: observe on staging, then enforce |
| First admin account | NOT CREATED, pending the authorised email |
| Vercel Hobby is non-commercial; a plan decision is needed | BLOCKED on owner |
| Rate-limit proxy hops and security headers on the real Vercel deployment | REQUIRES DEPLOYMENT CHECK |
| Admin and accessibility browser suites | NOT RUN in this task |
