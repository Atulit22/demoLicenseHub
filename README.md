# LicenseHub

A storefront and back office for software licences: a public catalogue (browse, filter, compare, wishlist, basket),
customer accounts and an administration application at `/admin`. Built with Next.js 16 (App Router, Cache Components),
React 19, Prisma 7 and PostgreSQL.

Ordering is **not open**. Carts, orders, payments and licence fulfilment are built and tested, but they stay off until
`COMMERCE_ENABLED=true` and every item in [docs/PRODUCTION-COMMERCE-CHECKLIST.md](docs/PRODUCTION-COMMERCE-CHECKLIST.md)
is signed off.

## Getting started

Requires Node.js 22.18+ (scripts run TypeScript directly). No PostgreSQL installation is needed for development.

```bash
npm ci
```

```bash
npm run db:dev
```

Leave `db:dev` running: it starts an embedded PostgreSQL, applies the migrations, seeds the reference catalogue and
writes `DATABASE_URL` and `NEXT_PUBLIC_SITE_URL` to `.env.local`. In a second terminal:

```bash
npm run admin:create -- --email you@example.com --name "Your Name" --role super_admin
```

```bash
npm run dev
```

The storefront is at http://localhost:3000 and the admin console at http://localhost:3000/admin. In development,
verification and reset emails can be read at `/api/dev/outbox`.

### Something to buy: development fixtures

The public seed loads the reference catalogue only, and none of it is orderable. To walk the whole purchase journey
locally, load the synthetic fixtures (with `db:dev` running):

```bash
npm run db:fixtures
```

It idempotently creates an administrator and a customer with a verified email (the development passwords are printed),
one sellable product, `fixture-office-suite`, with ten synthetic licence keys, and appends the missing local settings to
`.env.local`: the fake payment provider (no money moves), a generated `ENCRYPTION_KEY`, and a fake tax rule for the
made-up country `XX`. Restart `npm run dev` afterwards. It never touches existing `.env.local` values, and it refuses to
run with `NODE_ENV=production` or against a database that is not on this machine. Never import real licence keys into a
development database.

### A client demonstration (random credentials, demo-only database)

`npm run db:seed-demo` and `npm run db:reset-demo` build and empty a separate demonstration database with synthetic DEMO products and keys and freshly generated
passwords, and refuse to run against anything that is not a demo database. See [docs/DEMO.md](docs/DEMO.md). `db:fixtures` (known passwords) is for local and CI
throw-away databases only and refuses demo, staging and production database names.

## Checks

| Command | What it runs |
|---|---|
| `npm run typecheck` | Route type generation + `tsc` |
| `npm run lint` | ESLint |
| `npm run catalogue:test` | Unit tests (no database) |
| `npm run test:integration` | Integration tests, each file against a throw-away PostgreSQL |
| `npm run build` | Production build (needs no database) |
| `npm run e2e:checkout` then `npm run e2e:features` | Browser suites (Edge/Chrome) against a dev server on a throw-away database; see [e2e/README.md](e2e/README.md) |

Integration tests start their own embedded PostgreSQL by default. Set `TEST_DATABASE_URL` to a PostgreSQL server (a
superuser URL) to use that server instead: each test file then creates and drops its own database on it. This is how CI runs
them. The CI workflow (`.github/workflows/ci.yml`) runs typecheck, lint, the unit tests, the integration tests against a
PostgreSQL service, and a build with no `DATABASE_URL`; every step must pass before a change is merged.

## Configuration

Every environment variable is listed, with no values filled in, in [.env.example](.env.example). In production, set at
least `DATABASE_URL` and `NEXT_PUBLIC_SITE_URL`. The site URL must be exactly the origin the site is served from:
state-changing requests from any other origin are refused, and that includes sign-in. Apply migrations with
`npm run db:migrate`. Never edit the database by hand.

Before taking real orders, also configure (details in [docs/PAYMENTS-STRIPE.md](docs/PAYMENTS-STRIPE.md)):

* **Payments**: `PAYMENT_PROVIDER=stripe`, `PAYMENT_SECRET_KEY` (`sk_test_…` first), `PAYMENT_WEBHOOK_SECRET` (`whsec_…` of the
  endpoint `https://<site>/api/payments/webhook/stripe`), `PAYMENT_HOLD_MINUTES` from 30 to 120 (enforced). The `fake` provider is refused in production.
* **Email**: `SMTP_URL` and `MAIL_FROM`. Without both, nothing is delivered in production: outbox messages stay pending (never marked sent)
  and Admin > Configuration says so. Schedule the `sendEmails` job (and the others listed there) (`JOBS_SECRET`, [docs/JOBS.md](docs/JOBS.md)).
* **Tax**: `TAX_RULES_JSON` from your tax adviser. There is no built-in rate; an order for a country/tax class without a rule is refused.
* **Secrets**: `ENCRYPTION_KEY` (back it up apart from the database), `JOBS_SECRET`, `TRUSTED_PROXY_HOPS` matching your proxies.
* **Business details**: Admin > Business settings (legal name, address, VAT/registration numbers, support email). Invoices copy these
  when issued and an issued invoice can never change, so fill them in first.
* Then `COMMERCE_ENABLED=true`, once [docs/PRODUCTION-COMMERCE-CHECKLIST.md](docs/PRODUCTION-COMMERCE-CHECKLIST.md) is signed off.

## Documentation

| Doc | Topic |
|---|---|
| [docs/final-audit/](docs/final-audit/README.md) | Architecture overview, review findings and delivery plan (start here) |
| [docs/COMMERCE-ARCHITECTURE.md](docs/COMMERCE-ARCHITECTURE.md) | Domain model, order/payment/licence flow, API boundaries |
| [docs/COMMERCE-SLICE.md](docs/COMMERCE-SLICE.md) | The end-to-end order → licence slice and rate limiting |
| [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md) | Accounts, sessions, cookies, RBAC, CSRF |
| [docs/ADMIN.md](docs/ADMIN.md) | Admin routes, permissions, workflows, audit log |
| [docs/PERSISTENCE.md](docs/PERSISTENCE.md) · [docs/DATABASE.md](docs/DATABASE.md) | Repositories, transactions, schema |
| [docs/PAYMENTS-STRIPE.md](docs/PAYMENTS-STRIPE.md) | Going live: Stripe, SMTP email, test-mode checklist |
| [docs/NETLIFY.md](docs/NETLIFY.md) | Netlify deployment: one origin, scheduled jobs, pooling, webhook, environment, manual steps |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) · [docs/JOBS.md](docs/JOBS.md) | Health check, scheduled jobs, backups and recovery |
| [data/catalogue/README.md](data/catalogue/README.md) | Catalogue import pipeline |
| [roadmap.md](roadmap.md) | Product roadmap |
| [docs/launch-plan/](docs/launch-plan/MASTER_ROADMAP.md) | Current-state audit, launch roadmap and implementation backlog |
