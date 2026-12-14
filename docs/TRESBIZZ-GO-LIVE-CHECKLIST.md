# Tresbizz go-live checklist (what only the owner can supply or decide)

Nothing below is invented or defaulted by the code. Until each item is done, the shop stays closed or the feature is inert, by design.

## A. Netlify environment variables (Site settings > Environment variables)

| Variable | Value / how | Needed for |
|---|---|---|
| `DATABASE_URL` | PostgreSQL **pooled** URL with TLS (see docs/NETLIFY.md) | everything |
| `NEXT_PUBLIC_SITE_URL` | the exact public origin, e.g. `https://shop.tresbizztech.com` | CSRF origin check, payment return links |
| `ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` | encryption at rest, admin MFA secrets |
| `JOBS_SECRET` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` | scheduled functions (email sending, reconciliation) |
| `TRUSTED_PROXY_HOPS` | `1` on Netlify | correct rate limiting |
| `COMMERCE_ENABLED` | `true` only when everything else is ready | opens ordering |
| `PAYMENT_PROVIDERS` | `stripe`, `paypal` or `stripe,paypal` | checkout |
| `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` | Stripe secret/restricted key and the endpoint's `whsec_` | Stripe |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_ENVIRONMENT` | PayPal REST app (use `sandbox` first) | PayPal |
| `TAX_RULES_JSON` | `[{"id":"ae-standard","country":"AE","taxClass":"standard","rateBps":500}]` (the PDF's 5% UAE VAT). Add a rule only for a country the owner/accountant has decided to sell to. | checkout (a country with no rule cannot check out) |
| `SMTP_URL`, `MAIL_FROM` | any SMTP provider; sender on a domain verified with it (SPF/DKIM/DMARC) | **all** email: verification, order confirmation, team notification, invoice, fulfilment notice |
| `ORDER_NOTIFY_EMAIL` | optional; default `Sales@tresbizztech.com` | team new-order notification |
| `SUPPORT_ALERT_EMAIL` | `Sales@tresbizztech.com` | quotation requests / tickets reach the team |
| `OPS_ALERT_EMAIL` | an ops mailbox | provider refund/dispute alerts, dead-email alerts |

`NEXT_PUBLIC_STORE_CURRENCY=USD` is already set in `netlify.toml` (build-time). Verify with `npm run deploy:check-env -- --mode production --site-url <origin>`, then `npm run smtp:verify` and `npm run payments:preflight`.

## B. Owner decisions / actions

1. **Supplier agreement.** Admin > Suppliers > *Tresbizz Technologies (manual sourcing)* > tick the attestation and **Confirm agreement**, only if a signed resale agreement is on file. Until then every product shows as not orderable. The code never does this by itself.
2. **Super-admin account.** `npm run admin:create -- --email <owner> --name "<name>" --role super_admin` against the production database; the first sign-in enrols two-step verification (mandatory in production).
3. **Other countries and tax.** Only AE has a rule. Decide which other countries to serve and their rates (or whether export sales are zero-rated); add rules to `TAX_RULES_JSON`.
4. **Reference catalogue.** The store also lists ~49 older *reference* products (no price, not orderable, e.g. JetBrains, Microsoft 365). They are not in the Tresbizz PDF. Decide whether to keep them as "request a quotation" listings or archive them in Admin > Products.
5. **Prices in AED.** The shop sells in USD (PayPal cannot take AED). The PDF's AED prices are stored but not charged. Selling in AED means Stripe only and one rebuild with `NEXT_PUBLIC_STORE_CURRENCY=AED`.
6. **Seller details** (legal name, address, TRN/VAT number) in Admin > Settings: they appear on invoices and emails; none is invented.
7. **Payment sandbox run.** Run one Stripe test-mode and one PayPal sandbox purchase (docs/PAYMENTS-TEST-RUNS.md) before switching to live keys.

## C. Deploy
Netlify is not linked from this machine (no CLI, no site id, no token). Link the existing site, set section A, push the branch (never `main` without approval) and use the branch's Deploy Preview. `netlify.toml` already carries the build settings and the scheduled functions.
