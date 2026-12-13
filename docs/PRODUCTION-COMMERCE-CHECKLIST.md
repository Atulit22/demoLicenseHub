# Production commerce checklist

**This is the gate before real orders are enabled.** Do not set `COMMERCE_ENABLED=true` in production until
every item is checked, signed off by a named owner, and the end-to-end test at the bottom has passed.
Today: nothing below is done, ordering is off, and all 54 products are reference-only.

How the gate is enforced in code: `loadConfig` keeps commerce disabled unless `COMMERCE_ENABLED=true` **and**
`DATABASE_URL`, `NEXT_PUBLIC_SITE_URL`, `PAYMENT_PROVIDER`, `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET`,
a 32-byte `ENCRYPTION_KEY` and `TAX_RULES_JSON` are all set; and `orderability()` still refuses any variant that
is not `active`, `commercial`, supplier-authorised, priced by LicenseHub and in stock.

## Business and legal (information only LicenseHub can supply)

- [ ] **Authorised reseller confirmation** for each publisher (Microsoft, Adobe, Autodesk, JetBrains, ...): written, on file, per product line. Nothing is sold without it.
- [ ] **Supplier agreements** signed; `Supplier.agreementConfirmed` set only after review.
- [ ] **Supplier SKUs** for every product, mapped to variants (`SupplierProduct`).
- [ ] **Supplier costs** with currency and effective date (`SupplierCost`).
- [ ] **LicenseHub selling prices** per variant and currency, tax-inclusive or exclusive stated (`VariantPrice`, `priceBasis = licensehub`). No publisher list price is used as a selling price.
- [ ] **Real stock**: licence-key inventory for key-based products, or a supplier availability feed for others. No fake stock, no placeholder keys.
- [ ] **Authorised images**: product artwork with recorded rights (`images[].rights`, `rightsRef`).
- [ ] **Verified product descriptions**: the reference copy is original wording, not yet verified product by product against official pages; AutoCAD monthly/annual term availability and region applicability need confirming.
- [ ] **Company and legal information** (legal name, address, VAT ID, support contact) in `lib/site.ts`.
- [ ] **Terms and conditions**, **privacy policy**, **returns / refund policy** (digital licences have specific rules; get legal review).

## Tax

- [ ] **VAT rules decided with an adviser**: countries sold to, B2B reverse charge / VAT-ID validation, B2C rules, digital-services (OSS) obligations, rounding, invoice requirements.
- [ ] **Tax classes assigned** to every variant (`taxClass` is `unknown` today, which blocks orders).
- [ ] **`TAX_RULES_JSON`** configured (country × class × rate) and reviewed; prices stated tax-inclusive or -exclusive.
- [ ] **Invoices**: numbering, content and storage meet legal requirements (not built).

## Payments

- [ ] **Payment provider** chosen and a `PaymentProvider` implementation written, registered and reviewed.
- [ ] **Webhook verification** against the provider's signature scheme, using `PAYMENT_WEBHOOK_SECRET`; replay protection via `PaymentWebhookEvent`.
- [ ] **Refund workflow** (full and partial) built, tested and permissioned.
- [ ] Provider account in live mode, payout details, dispute process.
- [ ] Confirmed: no card data is ever stored or logged (hosted payment page only).
- [x] Payment start re-validates the order's reserved keys and extends the hold (`PAYMENT_HOLD_MINUTES`, default 30) in one transaction; see `docs/COMMERCE-SLICE.md`. **When wiring a real provider, set its checkout-session expiry to no more than that window**, so a payment cannot complete after the hold has ended.

## Customers, auth, email

- [x] **Customer authentication** built in phase 5: registration, sign-in/out, server-side sessions, email verification and password reset (see `docs/AUTHENTICATION.md`).
- [x] **Rate limiting** on sign-in (per address and per email), registration, forgot/reset password, verify-email, resend-verification, password change and admin sign-in (`docs/COMMERCE-SLICE.md`). Set `TRUSTED_PROXY_HOPS` for the host and verify it behind the real proxy.
- [ ] **Breached-password check** (customers and administrators).
- [x] **Administrator MFA** (TOTP + recovery codes, mandatory in production by default), password change/reset, invitations and session management: built and tested. **Still needs the real email provider** for reset and invitation emails to reach anyone (see docs/EMAIL-PROVIDER-REQUIREMENTS.md).
- [x] **Administrator authentication and RBAC** (`admin` / `super_admin`, explicit permissions, no public admin creation; `npm run admin:create`).
- [x] **Admin audit log** (append-only `AdminAuditLog`, written in the same transaction as each change) and the admin interface (`docs/ADMIN.md`).
- [ ] **Database role for the application must not hold DELETE / TRUNCATE / ALTER on `AdminAuditLog`** (the trigger blocks UPDATE and DELETE, not a superuser).
- [ ] **Email provider** chosen and integrated for verification and password-reset links (the `EmailSender` boundary exists; the default sender drops messages, so in production nobody can verify or reset until this is done), plus order confirmation and licence delivery.
- [ ] Content-Security-Policy with a per-request nonce (other security headers are set in `next.config.ts`).
- [ ] Data protection: retention, export and deletion for customers and orders.

## Fulfilment

- [ ] **Licence inventory** loaded through a controlled import (keys encrypted, fingerprinted, duplicates rejected).
- [ ] **Licence delivery** channel built (secure customer area and/or email), with access logging and revocation.
- [ ] Fulfilment failure handling: alerting when stock is short after payment, manual intervention path, automatic refund policy.
- [ ] Reservation expiry job (`releaseExpiredReservations`) scheduled.

## Platform

- [ ] **Production database** (managed PostgreSQL), migrations applied with `npm run db:migrate`, never by hand.
- [x] **Persistence adapters** (done, tested against real PostgreSQL, still switched off): repositories behind the pure rules and routes, with transactions around cart changes, order creation, payment events and reserve → assign. See `docs/PERSISTENCE.md`.
- [ ] Re-run `npm run test:integration` against the production PostgreSQL major version before launch, and load-test the cart and order paths.
- [ ] **Backups** with a tested restore; point-in-time recovery.
- [ ] **Monitoring and alerting**: errors, failed payments, webhook failures, fulfilment failures, reservation backlog.
- [ ] **Production secrets** in the host's secret store, rotated; `ENCRYPTION_KEY` backup and rotation plan (the ciphertext format is versioned `v1`).
- [ ] **`TRUSTED_PROXY_HOPS` verified in staging behind the exact production proxy chain** (CDN, WAF, load balancer): send requests with a forged `X-Forwarded-For` and confirm the per-address limiters see the real client address, that two different clients get different buckets, and that no request falls into the shared `unknown` bucket. Repeat whenever a proxy layer is added or removed (`docs/COMMERCE-SLICE.md`, "`TRUSTED_PROXY_HOPS` is a deployment requirement").
- [ ] **Rate limiting** for the anonymous cart and order endpoints (payment and reveal are limited in code; sign-in is covered above). Consider edge limits too.
- [ ] **Security review** and dependency audit; CSRF re-assessed once cookie sessions exist (today: Origin check + JSON-only bodies).
- [ ] Reference products promoted to `commercial` / `active` only through a reviewed import, never by editing rows.

## End-to-end payment test

- [ ] In the provider's **test mode** with real code paths: add to cart → create order → pay → webhook → paid → staff select and assign the key → deliver → licence-ready email.
- [ ] Failure paths: declined card, abandoned checkout, duplicated webhook, out-of-order webhook, price changed in cart, stock exhausted after payment.
- [ ] Manual fulfilment (always on; `FULFILMENT_MODE` must be unset): a paid order delivers nothing until a person selects the key(s) and approves it in Admin > Orders; approving without a selection is refused; the customer gets "payment received" first and "licence ready" only after approval; the staff member, key and time are recorded.
- [ ] Refund (full and partial) end to end, including licence revocation.
- [ ] **Written acceptance of licence-key resale from each payment provider** (Stripe and PayPal separately): `docs/PAYMENT-PROVIDER-ACCEPTANCE.md`. Sandbox success does not count.
- [ ] Reconciliation: orders, payments and the provider's dashboard agree to the cent.
- [ ] Repeat once in live mode with a small real purchase and refund before announcing.

## Information LicenseHub must provide

Legal entity and address · VAT registration and tax advice · the publishers/suppliers it is authorised to
resell and the agreements · supplier SKUs, costs and stock sources · selling prices and currencies · payment
provider choice · email provider · which countries it sells to · terms, privacy and refund policies · product
imagery with permission · who the administrators are.
