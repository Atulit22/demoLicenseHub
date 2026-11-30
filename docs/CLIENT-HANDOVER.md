# Client handover: what is built, what you must decide, what you must supply

Written 2026-11-11. This page separates three kinds of work so nobody mistakes one for another:

* **Built** in the repository and verified (see `docs/PRE_DEPLOYMENT_COMPLETION_REPORT.md` for exactly what was run);
* **Owner decisions**: only the business owner can make them. The software has no built-in answer and deliberately invents none;
* **Professional advice**: legal, tax and compliance questions a lawyer or accountant must answer. Nothing in this repository is legal, tax or financial advice.

## 1. Owner decisions and supplied facts (nothing below has a default or a placeholder that is safe to ship)

| # | Item | Where it is entered | What the code does until it is supplied |
|---|---|---|---|
| B1 | Payment provider, a Stripe account, **written** acceptance of reselling software licences | `PAYMENT_PROVIDER`, `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` | commerce stays off (`COMMERCE_ENABLED` must be `true` **and** everything it needs present) |
| B2 | Email provider and a **sending domain** you control (SPF, DKIM, DMARC) | `SMTP_URL`, `MAIL_FROM` (section 3) | nothing is delivered; messages wait in the outbox |
| B3 | Seller identity: legal name, address, registration and VAT numbers, support contact | Admin > Settings | Admin > Configuration "Before real orders are taken" lists it as missing |
| B4 | Terms of Sale, privacy notice, withdrawal / digital-content wording, refund policy | `src/lib/legal.ts` (still the placeholder `placeholder-terms-v0`) and the Terms page | checkout shows placeholder text; **do not launch with it** |
| B5 | Tax: countries, rates, B2C/B2B, invoice and credit-note rules, data-retention rules | `TAX_RULES_JSON`, a tax class per product | orders cannot be created without a matching rule |
| B6 | Hosting plan and region, scheduler for `/api/internal/jobs/*`, number of proxies, secret storage, backup owner, who keeps `ENCRYPTION_KEY` | `docs/NETLIFY.md` | n/a |
| B7 | Supplier / publisher authorisations, supplier SKUs, costs, **selling prices**, real licence stock, authorised product images | Admin > Suppliers, Pricing, Licences | the 54 catalogue products are reference-only and cannot be bought |
| B8 | Refund policy for a key the customer has already seen | `REFUND_REVEALED_KEYS` (`deny` default / `allow`) | `deny` |
| B9 | Fraud limits | `FRAUD_FIRST_ORDER_CAP_CENTS`, `FRAUD_DAILY_SPEND_CAP_CENTS` | no limit |
| B10 | Launch scope (guest checkout, discount rules) | planning | guest checkout does not exist; coupons do |
| B11 | Breached-password check: third-party k-anonymity lookup, an offline list, or neither | see `docs/SECURITY-AUDIT.md` | not implemented; length and common-password rules apply |
| D-07..D-13 | Bundle delivery, currencies, access during a dispute, subscription expiry, replacement window, support alert recipient (`OPS_ALERT_EMAIL`), when to enforce the CSP | `docs/NEXT_DEVELOPMENT_PHASES.md` | documented defaults |

## 2. Professional advice required (not engineering)

* **Legal:** the texts in B4; consumer-law treatment of digital content and withdrawal; whether reselling each publisher's licences is permitted (B1, B7).
* **Tax:** B5, including which invoices and credit notes are required and how long records must be kept. Account deletion (right to erasure) is intentionally not built until retention is decided.
* **Privacy:** whether the optional breached-password lookup (B11) is acceptable, and what the privacy notice must say about it.

## 3. Preparing a real SMTP provider (technical, can be done once B2 is decided)

No provider is hard-coded. Any provider that offers SMTP works; switching is configuration.

1. Verify the sending domain with the provider: SPF, DKIM, and a DMARC policy.
2. Set `MAIL_FROM` to an address on that domain, for example `LicenseHub <no-reply@your-domain>` (replace with your own domain).
3. Set `SMTP_URL` to `smtps://USER:PASSWORD@HOST:465` (or `smtp://HOST:587` for STARTTLS). It contains the password: store it as a host secret, never in a file in the repository.
4. Set `OPS_ALERT_EMAIL` (up to five addresses) so provider disputes and refunds made outside LicenseHub reach someone.
5. On the staging site: trigger a registration (verification email), a password reset, an administrator invitation and a test order. Check each arrives, links open the site, and the order email contains **no licence key**.
6. Watch Admin > Jobs and Admin > Exceptions for dead letters; "Send again" retries once.

What is verified today: the SMTP transport against a local SMTP sink (headers, Message-ID, fragment links, refused recipient, refused connection) and the outbox
retry / dead-letter / resend behaviour. What is **not** verified: delivery by any real provider, spam placement, bounces.

## 4. Key custody (do this before staging holds anything you care about)

`ENCRYPTION_KEY` encrypts every licence key and every administrator's two-step secret. A database backup restored **without** the same key yields keys nobody
can read. Verified in the restore drill: a restored copy decrypts with the original key and not with any other.

* Generate once: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
* Keep one copy in the host's secrets manager and one offline copy held by the owner. Never store it next to the database backups, in a ticket, or in chat.
* There is **no key-rotation tool**. Changing the key makes existing stock unreadable until a re-encryption procedure exists; treat the key as permanent.
* The demo environment uses a different key from production (`docs/DEMO.md`).

## 5. Where things are documented

| Need | Document |
|---|---|
| Deploy to Netlify (not yet done) | `docs/NETLIFY.md` |
| Staging checklist | `docs/STAGING-READINESS.md` |
| Single list of launch blockers | `docs/LAUNCH-ROADMAP.md` |
| Backups, recovery, jobs, health | `docs/OPERATIONS.md`, `docs/JOBS.md` |
| Database, migrations, roles | `docs/DATABASE.md`, `prisma/roles.sql` |
| Security status | `docs/SECURITY-AUDIT.md` |
| Stripe set-up and edge cases | `docs/PAYMENTS-STRIPE.md` |
| **Ordered external setup (Stripe, Postmark, Neon, Netlify, backups, monitoring)** | `docs/EXTERNAL-SETUP.md` |
| **What is verified, unverified and blocked (the completion ledger)** | `docs/COMPLETION-LEDGER.md` |
| Demo seed / reset | `docs/DEMO.md` |
| Every environment variable | `.env.example` (the architecture test keeps it equal to what the code reads) |
| What was run before staging, and the results | `docs/PRE_DEPLOYMENT_COMPLETION_REPORT.md` |
