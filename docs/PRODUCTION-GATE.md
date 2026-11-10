> **Partly stale (checked 2026-11-10).** Statements below that checkout, refunds, a payment adapter or SMTP do not exist are out of date; current status is in [LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md). The "who must decide" content still applies.

# Production gate: business, legal, environment and acceptance dependencies

Companion to `docs/PRODUCTION-COMMERCE-CHECKLIST.md` (what must be true before orders are enabled) and
`docs/PAYMENT-PROVIDER-DECISION.md` / `docs/EMAIL-PROVIDER-REQUIREMENTS.md`. This file lists **who must decide or confirm what**,
and what the project needs in order to be tested without real money or real keys. Nothing here is legal or tax advice:
items marked **[ADVISER]** need a qualified accountant or lawyer, and the application must not encode a guess.

## 1. Current status (verified against the code, October 2026)

| Area | State |
| --- | --- |
| Storefront | Reads PostgreSQL (`lib/catalogue/source.ts` -> `storefrontCatalogue.ts`), no file fallback. Cart works; checkout payment does not exist. |
| Products | 54 reference products, none sellable. `orderability()` requires: commercial, active, supplier-authorised, LicenseHub price, stock. |
| Orders | Persistence, snapshots, status events, idempotent creation: built and tested on PostgreSQL; **commerce is switched off** (`COMMERCE_ENABLED`). |
| Payments | Provider-neutral interface + replay ledger + webhook processing; **only a fake provider** (refused in production). No refund ledger, no dispute model. |
| Licences | Encrypted + fingerprinted; reserve/assign/deliver under row locks (`FOR UPDATE SKIP LOCKED`); customer reveal is owner-only, rate-limited, logged; admin import, detail, disable. |
| Customers | Registration, login, server sessions, verification, reset: built. **Nothing is emailed in production.** |
| Admin | RBAC (`admin`/`super_admin`), append-only audit, ~30 pages. TOTP MFA, invitations, password change/reset and session management built; reset/invitation **emails** await the email provider. |
| Rate limiting | **Implemented** (DB-backed, shared by all instances; per address, account or session) for customer + admin login, register, forgot/reset password, verify-email, resend-verification, customer password change, payment, reveal. Sign-in is also limited per email. `TRUSTED_PROXY_HOPS` must be verified behind the real proxy chain (see COMMERCE-SLICE.md). |
| Email | Auth tokens only; unconfigured in production (see email doc). |
| Support, refunds, replacement | **Do not exist.** Blocked on payment + email providers. |

## 2. Decisions the client must make (nothing below can be inferred from code)

1. Payment provider, **and** that provider's written acceptance of this business model (see payment doc).
2. Email provider and the production sending domain.
3. Legal entity that sells (the UAE company, or a different seller of record / merchant-of-record model).
4. Countries sold to (drives tax, consumer-law and provider eligibility).
5. B2C only, or B2B too (VAT-ID validation and reverse charge exist only for B2B).
6. Refund and defective-key policy (time limits, replacement-first or refund-first, handling of revealed keys).
7. Hosting platform for staging and production, and who holds the encryption-key escrow.

## 3. Business and sourcing checklist

* [ ] Legal entity name, UAE trade licence / registration number, registered address, support contact, billing email, production domain. (Company details go in `src/lib/site.ts`; none are invented.)
* [ ] For **each publisher**: written reseller authorisation covering the product lines, regions and (for second-hand) provenance. Record per supplier/product in `Supplier`/`SupplierProduct`; `agreementConfirmed` only after review.
* [ ] Supplier agreements, SKUs, costs, stock sources, and a provenance record per imported batch (done: each import records importer, time, file, purchase reference and cost per key, plus the supplier on every key; see `docs/ADMIN.md`). Supplier agreements and reseller authorisations remain the client's to supply.
* [ ] Selling prices and currency, tax-inclusive or exclusive stated.
* [ ] Authorised product images and verified descriptions (checklist items).

## 4. Tax **[ADVISER]**

* [ ] VAT registration status of the UAE entity and in which EU states (OSS / non-Union OSS applicability for non-EU sellers of digital services).
* [ ] Treatment of B2C vs B2B sales, VAT-ID validation, invoice content/numbering/storage, credit notes for refunds.
* [ ] `TAX_RULES_JSON` filled **only** from the adviser's rules (the code has none built in, and a test forbids hard-coded rates). `taxClass` is `unknown` on every product until assigned.

## 5. Legal **[ADVISER]**

* [ ] Terms of Service, Privacy Policy, Refund/Returns Policy, licence terms shown at purchase.
* [ ] EU digital-content rules: handling of the right of withdrawal for immediately delivered digital content (explicit consent/acknowledgement captured and confirmed on a durable medium). What exact wording and checkbox flow is required is for the adviser to specify.
* [ ] Consumer-rights information, data retention periods, GDPR roles, DPA with providers, records of processing, deletion/export procedure.
* [ ] Whether second-hand licence sales are lawful for each publisher/jurisdiction.

## 6. Environments and secrets

| | Development | Staging | Production |
| --- | --- | --- | --- |
| Database | embedded PostgreSQL (`npm run db:dev`, `.dev-db/`, git-ignored) | its own managed PostgreSQL | managed PostgreSQL, backups + PITR |
| Payment | `PAYMENT_PROVIDER=fake` only | provider **test mode** | provider live mode |
| Email | dev outbox | provider sandbox / test domain | verified domain |
| Keys | synthetic strings only | synthetic strings only | real keys **only after** backups, key escrow and restore test |
| Secrets | `.env.local` (git-ignored) | host secret store | host secret store, rotated |

Secrets inventory (none may be committed, logged, in fixtures, in audit data or in the roadmap): `DATABASE_URL`, `ENCRYPTION_KEY`,
`PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET`, email API key and webhook secret (when chosen). Verified: `.env.local` and `.dev-db/` are git-ignored; the only committed env file is `.env.example` with empty values.

**Findings to address before real keys exist:**

1. `ENCRYPTION_KEY` is used both to encrypt keys (AES-256-GCM) **and** as the HMAC key for fingerprints (`security.ts`). Rotating or losing it affects both. Separate keys (or a key-versioning scheme beyond the `v1` ciphertext prefix) should be decided before launch; ciphertext is versioned, fingerprints are not.
2. Key escrow/backup and a restore drill are unaddressed (roadmap Step 7 / checklist). **Real licence keys must not be imported before this exists.**
3. There is no start-up check that refuses to run in production with commerce enabled and an unconfigured email sender; today the sender silently drops messages.

## 7. Test identities and data (all non-production)

| Need | How it works today |
| --- | --- |
| Test admin | `npm run admin:create -- --email … --name … --role super_admin` (interactive password, writes only to the database named by `DATABASE_URL`, confirms host/db). Use only against the **development** database. |
| Test customer | Register through the storefront; in development the verification link appears at `/api/dev/outbox`. No script creates a pre-verified customer. |
| Test supplier, commercial product, test keys | Only inside automated tests (`src/server/testing/fixtures.ts`). **No development command seeds a sellable product** (supplier with confirmed agreement, mapping, price, availability, tax class, tax rules, synthetic keys), so a browser acceptance run cannot currently reach checkout. |
| Test payments | Fake provider (`PAYMENT_PROVIDER=fake`, non-production, with a webhook secret). It proves architecture only. |

## 8. Browser acceptance: what is missing

Required flow: customer register/login -> browse -> add to cart -> checkout -> payment -> order -> licence delivery -> account access;
admin login -> orders -> payment -> fulfilment -> inventory -> customer -> audit.

Missing, in order:

1. A development fixtures command (admin, verified customer, sellable synthetic product, own-stock supplier, synthetic keys, fake tax rules). Safe to build now; **not yet built**.
2. A checkout page that creates an order and starts a payment (does not exist) and a payment provider that can complete it (only the fake exists).
3. Delivery notification email (no provider) and the customer reveal UI check (exists in the account area; needs a delivered order to test).
4. Admin credentials for the tester (created by the operator with `admin:create`; never shared in chat or committed).

## 9. Blockers

* **BLOCKING:** payment provider selection + written acceptance; email provider selection; reseller authorisations and supplier agreements; tax and legal adviser sign-off; encryption-key escrow/restore.
* **NON-BLOCKING (before launch, not before building):** CSP nonce; audit-table database role without DELETE/TRUNCATE; separate fingerprint key.
* **FUTURE:** support cases, replacement, refunds (blocked on the two providers); invoices and credit notes; analytics; finer admin roles.
