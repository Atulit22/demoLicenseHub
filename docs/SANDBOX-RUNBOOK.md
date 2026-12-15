# Sandbox runbook: Stripe test mode, PayPal sandbox, SMTP

Status 2026-12-15 (updated after the sandbox-setup session): **nothing in this runbook has been executed against a real provider.** No sandbox credentials exist on the development machine (the only `PAYMENT_SECRET_KEY` found locally is the `dev-only` stand-in for the fake provider). Automated, mocked/stand-in tests: 570 unit and 777 integration pass (rerun 2026-12-15 on a disposable embedded PostgreSQL, port 54391). The detailed row-by-row checklists already exist and are not repeated here: `docs/PAYMENTS-TEST-RUNS.md` (T10/T11 status table), `docs/PAYMENTS-STRIPE.md` section 3, `docs/PAYMENTS-PAYPAL.md` section 4, `docs/SMTP-EXTERNAL-VERIFICATION.md`.
This file is the single ordered procedure, the exact configuration, and the list of what to supply.

Rules: test keys only (`sk_test_`), `PAYPAL_ENVIRONMENT=sandbox`, a **disposable** database, a mailbox you own. `COMMERCE_ENABLED=true` only inside the disposable run, never on `tresbizz.vercel.app`.

## 1. Configuration (names only; put values in git-ignored `.env.local`)

```
# site and shop
NEXT_PUBLIC_SITE_URL=https://<public https URL of the test deployment or tunnel>
DATABASE_URL=<DISPOSABLE database, never Neon production>
ENCRYPTION_KEY=<node -e "console.log(require('crypto').randomBytes(32).toString('base64'))">
COMMERCE_ENABLED=true
PAYMENT_PROVIDERS=stripe,paypal
PAYMENT_HOLD_MINUTES=30
TAX_RULES_JSON=[{"id":"ae-standard","country":"AE","taxClass":"standard","rateBps":500}]   # sandbox only: a test rule, not tax advice
JOBS_SECRET=<random, 32+ chars>

# Stripe test mode
PAYMENT_SECRET_KEY=sk_test_...
PAYMENT_WEBHOOK_SECRET=whsec_...        # the secret of the TEST-mode endpoint (or of `stripe listen`)

# PayPal sandbox
PAYPAL_ENVIRONMENT=sandbox
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_MERCHANT_ID=...                  # the SANDBOX business account's merchant id

# SMTP (a provider test mailbox you own)
SMTP_URL=smtps://USER:PASSWORD@host:465
MAIL_FROM="Tresbizz <no-reply@your-domain>"
ORDER_NOTIFY_EMAIL=<your own test mailbox, NOT Sales@tresbizztech.com during tests>
OPS_ALERT_EMAIL=<your own test mailbox>
```

`TRUSTED_PROXY_HOPS=1` on Vercel. Do not set `FULFILMENT_MODE` (removed; any value keeps commerce closed).

## 2. Webhook endpoints

| Provider | URL | Events |
|---|---|---|
| Stripe (test mode) | `<NEXT_PUBLIC_SITE_URL>/api/payments/webhook/stripe` | the 12 in `docs/PRELAUNCH-INTEGRATION.md` section 2; payload style **snapshot** |
| PayPal (sandbox app) | `<NEXT_PUBLIC_SITE_URL>/api/payments/webhook/paypal` | the 12 in section 3 of the same file |

Stripe API version: the adapter pins `Stripe-Version: 2024-06-20` on its own requests. Create the webhook destination with the same version (Workbench shows it; set it deliberately and write it down in PAYMENTS-TEST-RUNS.md) so event payloads match what the handlers were tested against. A newer version is likely fine for the fields used, but that is unverified until a real event is delivered.
PayPal `payee`: the merchant check (`PAYPAL_MERCHANT_ID`) refuses a different payee but accepts an order where PayPal omits `payee`. PayPal's Orders v2 documents `purchase_units[].payee.merchant_id` in responses, but this has **not** been observed here; `npm run paypal:payee-check` is the proof. If it reports the payee present and matching, the check can safely be tightened to refuse a missing payee.

Local alternative for Stripe: `stripe listen --forward-to localhost:3000/api/payments/webhook/stripe --events <the 12>` (its `whsec_` differs from a Dashboard endpoint's). PayPal needs a public https URL (tunnel or staging).
Without credentials, the endpoints' behaviour is already covered: an unsigned or forged body is refused 400 and records nothing (probes 31/31, contract integration tests); the provider-side registration is the part that needs you.

## 3. Procedure (in this order; stop at the first FAIL and fix it)

1. `npm run payments:preflight -- --offline`, then `npm run payments:preflight` (authenticates Stripe test key and PayPal sandbox app; refuses live keys). Exit 0 required.
2. `npm run deploy:check-env -- --mode staging --production-values-file <path outside the repo holding the production DATABASE_URL, ENCRYPTION_KEY, JOBS_SECRET>`: no FAIL. The second flag makes staging FAIL if it shares the production database (same server and database name; pooled and direct endpoints count as the same), `ENCRYPTION_KEY` or `JOBS_SECRET`. No value is printed. Delete that temporary file afterwards.
3. `npm run paypal:payee-check` (**new**): creates one unpayable 1.00 USD sandbox order and confirms PayPal returns `payee.merchant_id` and that it equals `PAYPAL_MERCHANT_ID`. If it reports no payee, do not rely on the merchant check; tell the developer. If the id does not match, correct the variable first (a wrong id would make the app refuse every order).
4. `npm run smtp:verify` (connects and authenticates), then `npm run smtp:verify -- --send-to <your mailbox>`; open the mailbox and confirm arrival, sender name and that it is not in spam. Then check SPF/DKIM/DMARC pass in the message headers.
5. Stripe, in the order of `docs/PAYMENTS-STRIPE.md` section 3 / `PAYMENTS-TEST-RUNS.md` T10: success card `4242 4242 4242 4242`, then approve in Admin > Orders (licence delivery); decline card `4000 0000 0000 0002`; abandon and expire; resend an event (must answer `duplicate`); partial then full refund; refund from the Stripe Dashboard (provider case); concurrent last key.
6. PayPal, `PAYMENTS-PAYPAL.md` section 4 (12 rows) with sandbox buyer accounts: purchase and delivery, closed tab after approval, decline, cancel, expired hold, resend event, forged body, partial and full refund, dashboard refund, dispute, reconcile.
7. Email checks during 5 and 6: customer "payment received", customer "licence ready" after approval, sales notification, invoice link, and **exactly one** of each per order even after resending webhooks. Admin > Jobs: outbox pending 0, dead 0. Then stop SMTP (wrong password on purpose) and confirm a message retries and, after 8 attempts, becomes a dead letter that an administrator can resend.
8. Record every row in `docs/PAYMENTS-TEST-RUNS.md` (date, who, pass/fail, order numbers, never secrets). A real payload that differs from what the adapter assumes is a defect to fix before launch.

## 4. What the developer can and cannot do without you

| Can do now (done) | Needs your credentials or accounts |
|---|---|
| Both adapters, webhook pipelines, outbox, retries, dead letters and licence delivery against stand-ins: 570 unit and 777 integration tests | Everything in procedure steps 1 to 7 |
| Local SMTP wire test (our transport to a local SMTP sink, headers and fragment links) | Delivery through a real provider, inbox placement, SPF/DKIM/DMARC |

An attempt to use a throw-away third-party SMTP test service was declined by the environment's safety control, so no outside SMTP service has been contacted.
