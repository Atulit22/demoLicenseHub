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

## Checks

| Command | What it runs |
|---|---|
| `npm run typecheck` | Route type generation + `tsc` |
| `npm run lint` | ESLint |
| `npm run catalogue:test` | Unit tests (no database) |
| `npm run test:integration` | Integration tests, each file against a throw-away PostgreSQL |
| `npm run build` | Production build (needs no database) |

## Configuration

Every environment variable is listed, with no values filled in, in [.env.example](.env.example). In production, set at
least `DATABASE_URL` and `NEXT_PUBLIC_SITE_URL`. The site URL must be exactly the origin the site is served from:
state-changing requests from any other origin are refused, and that includes sign-in. Apply migrations with
`npm run db:migrate`. Never edit the database by hand.

## Documentation

| Doc | Topic |
|---|---|
| [docs/final-audit/](docs/final-audit/README.md) | Architecture overview, review findings and delivery plan (start here) |
| [docs/COMMERCE-ARCHITECTURE.md](docs/COMMERCE-ARCHITECTURE.md) | Domain model, order/payment/licence flow, API boundaries |
| [docs/COMMERCE-SLICE.md](docs/COMMERCE-SLICE.md) | The end-to-end order → licence slice and rate limiting |
| [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md) | Accounts, sessions, cookies, RBAC, CSRF |
| [docs/ADMIN.md](docs/ADMIN.md) | Admin routes, permissions, workflows, audit log |
| [docs/PERSISTENCE.md](docs/PERSISTENCE.md) · [docs/DATABASE.md](docs/DATABASE.md) | Repositories, transactions, schema |
| [data/catalogue/README.md](data/catalogue/README.md) | Catalogue import pipeline |
| [roadmap.md](roadmap.md) | Product roadmap |
