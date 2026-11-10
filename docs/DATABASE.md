# Database: create, migrate, seed, reset

PostgreSQL + Prisma 7. The schema is `prisma/schema.prisma`; migrations are in `prisma/migrations`
(never edit the production schema by hand). The storefront **reads PostgreSQL at runtime** (catalogue pages, search, navigation, product pages), as do the admin and commerce code;
`data/catalogue/approved` is only the seed/import source (`npm run db:seed`). `npm run db:dev` starts a local database for development.

## Prisma setup

Prisma ORM 7.10.1 with the `pg` driver adapter. The client is generated into `generated/prisma` (git-ignored)
by `npm run db:generate`, which also runs on `npm install`; the datasource URL is read from `DATABASE_URL` in
`prisma.config.ts`. Application code uses the single client in `src/server/db/prisma.ts` and only through the
repositories in `src/server/repositories` (see [PERSISTENCE.md](PERSISTENCE.md)).

## Create a database

Any PostgreSQL 14+ works (a managed service in production). Locally:

```sql
CREATE DATABASE licensehub_dev;
```

Copy `.env.example` to `.env` and set (do not commit `.env`):

```
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/licensehub_dev?schema=public"
```

## Migrations

| Command | Use |
| --- | --- |
| `npm run db:migrate` (`prisma migrate deploy`) | apply pending migrations; what CI and production run |
| `npm run db:migrate:dev` | development only: create a new migration after editing `schema.prisma`, apply it |
| `npm run db:status` | show applied / pending migrations |
| `npm run db:generate` | regenerate the Prisma client (also runs on `npm install`) |

Migrations in the repo:

1. `20261026000000_init`: generated from the schema (`prisma migrate diff --from-empty --to-schema ... --script`).
2. `20261026000100_integrity_checks`: hand-written CHECK constraints and a partial unique index that
   Prisma's schema language cannot express (price/basis rules, non-negative money, order totals add up,
   positive quantities, one open cart per customer).
3. `20261026000200_persistence_support`: additive only. `Order.idempotencyKey` + unique `(customerId, idempotencyKey)`,
   `LicenceInventory.reservedForOrderItemId` (+ foreign key, index, CHECK that a reservation names its order item
   and expiry), `Cart(status, expiresAt)` index. Nothing is dropped or rewritten, so it applies to an existing
   seeded database; manual rollback SQL is in the file's header comment. Never edit an applied migration: add a new one.
4. `20261027000000_auth_foundation`: administrators, sessions and one-time tokens (`docs/AUTHENTICATION.md`).
5. `20261028000000_admin_audit`: additive. `AdminAuditLog` (append-only: a trigger refuses UPDATE and DELETE; bounded-text CHECK) and
   list indexes on `Customer`, `Order`, `Payment` `createdAt` and `LicenceInventory.status`. Starts empty; touches no row.
   Tested from empty and as an upgrade of a seeded Phase 5 database (`adminUpgrade.integration.ts`); rollback SQL in the header.

6. `20261029000000_storefront_catalogue`: additive only. `ProductVariant`: `edition`, `kind`, `architecture`, `included`, `requirements`, `activation`, `regionNote`,
   `availabilityText`, `deliveryNote`, `featured`, `badges`, `provenance`; table `ProductRelation` (related / recommended / bundle / upgrade links, ordered);
   `position` on `Publisher`, `Category`, `Subcategory`. Defaults everywhere, so it applies to an existing seeded database; the seed then fills the new columns
   (fill-only). Tested as an upgrade of a seeded database. Rollback SQL is in the file header. The Prisma generator enables `relationJoins` (one statement per hydrate).

Changing the schema: edit `schema.prisma`, run `npm run db:migrate:dev -- --name <what>`, review the SQL,
commit both. In production only `db:migrate` runs, ideally from CI before the new version starts. Take a
backup first for anything that drops or rewrites data.

## Seed

```
npm run db:seed -- --dry-run    # show the plan, no database needed
npm run db:seed                 # write to DATABASE_URL (new rows; existing rows are only completed where fields are empty)
npm run db:seed -- --refresh    # also re-copy descriptive fields of rows that are still reference-origin (never commercial rows)
```

Writes the 54 reference products as `reference` / `inactive` / `unknown` availability, with **no** prices,
stock, SKUs, suppliers, costs or licence keys. Safe to re-run: rows are matched by stable catalogue ids and
commercial fields of existing rows are not touched. Refuses to run with `NODE_ENV=production` unless
`--allow-production` is passed.

## Reset development data

```
npm run db:reset      # prisma migrate reset: drops ALL data in DATABASE_URL, re-applies migrations
npm run db:seed
```

`migrate reset` is destructive: run it only against a development database. It never runs automatically.

## Tests and the test database

| Command | What it runs | Database |
| --- | --- | --- |
| `npm run catalogue:test` | unit tests: domain rules, catalogue, security, architecture rules, and the migration SQL on in-memory PostgreSQL (PGlite) | none needed |
| `npm run test:integration` | repositories, transactions, concurrency, constraints, seed, drift and the real API handlers (`src/server/**/*.integration.ts`) | a **throw-away real PostgreSQL per test file** |
| `npm run test:all` | both | |

Integration tests start their own server with `embedded-postgres` (real PostgreSQL binaries, a temp data
directory, a free port), apply the real migration files, and delete everything afterwards. They never read
`DATABASE_URL` and cannot touch a developer or production database. The first run downloads the platform's
PostgreSQL binaries through npm; startup takes about 8 seconds per file. It will not run as the Unix `root`
user (a PostgreSQL restriction); use a normal user in CI.

**Encoding.** Every PostgreSQL used with LicenseHub must be **UTF-8**. Product names and descriptions imported from a spreadsheet routinely contain characters outside the
Windows code page (a check mark, Chinese or Cyrillic text); a `WIN1252` database cannot store them and the write fails. The test servers and `npm run db:dev` now create new
clusters with `--encoding=UTF8 --locale=C`; a `.dev-db` folder created earlier keeps the encoding it was created with (check with `SHOW server_encoding`), and fixing it means
creating a new one and re-seeding. Managed production databases are UTF-8 by default: confirm it.

The test servers run with `io_method=sync` (`src/server/testing/testdb.ts`). With PostgreSQL 18's default (`worker`) on
Windows, stopping a server could leave an orphaned I/O worker process holding the data directory and the inherited
stderr pipe: the directory could not be removed (`EBUSY`/`EPERM`) and the test process never exited, so
`npm run test:integration` appeared to hang for hours after every test had passed. Removing a throw-away
directory that Windows still holds is best-effort and never fails a test. The full suite takes about 100 seconds.

The integration tests also prove: the full migration chain from an empty database; upgrading an
already-seeded database to the latest migration without data loss; the seed run twice; and that the migrated
database equals `schema.prisma` (no drift).

To try `prisma migrate deploy` and `npm run db:seed` by hand without installing PostgreSQL, start any
`embedded-postgres` instance and point `DATABASE_URL` at it.

## Environment variables

Only the variables the code reads are in `.env.example` (a test checks the two match). The database needs
`DATABASE_URL` (server-only; never `NEXT_PUBLIC_*`). Commerce also needs the rest of the template, and stays off
unless `COMMERCE_ENABLED=true` **and** all of them are set. Never commit `.env`.

## Upgrading to Prisma 8

Prisma 8 was a release candidate when this was built. When it is stable, follow Prisma's 7 → 8 guide: the
schema, `prisma.config.ts`, the generated-client import in `src/server/db/prisma.ts` and the adapter are the only
touch points.

## Production access and roles

The database must never be reachable from the internet, and the application must not use the schema owner or a superuser.
Required setup: a migrator role and an app role, TLS with `sslmode=verify-full`, a private network, and timeouts. It is
listed with sample SQL in [final-audit/06-api-database-exposure.md](final-audit/06-api-database-exposure.md#database).

### Runtime role script (`prisma/roles.sql`)

The application must connect as a member of `licensehub_app`, never as the table owner. `prisma/roles.sql` creates that group role
(NOLOGIN, no password in the file) and gives it **row privileges only**: `SELECT/INSERT/UPDATE/DELETE` on the application tables; no
`TRUNCATE`, `REFERENCES` or `TRIGGER`; no ownership (so no `ALTER`, `DROP` or `DISABLE TRIGGER`); no `UPDATE/DELETE` at all on the
append-only `AdminAuditLog`, `FulfilmentEvent`, `Invoice` and `LicenceAccessLog`; nothing on `_prisma_migrations`; no `CREATE` in the schema.

1. Migrations keep running as the owner (the "migrator"), e.g. `MIGRATOR_DATABASE_URL`, used only by the deploy pipeline for `npm run db:migrate`.
2. After **every** migration deploy, the migrator runs `psql "$MIGRATOR_DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/roles.sql` (idempotent;
   it also sets default privileges so new tables are usable, and re-applies the revocations).
3. Once, an administrator creates the login role with a password from the secret store (never committed):
   `CREATE ROLE licensehub_app_login LOGIN PASSWORD '<secret>' IN ROLE licensehub_app;` and the application's `DATABASE_URL` uses it.

Verified by `src/server/db/roles.integration.ts`: the full purchase path (key import, cart, order, payment, webhook fulfilment, invoice,
reveal, refund completion, outbox email, all three jobs) runs as a member of the role, and `TRUNCATE`/`DELETE`/`UPDATE` on the audit log,
`UPDATE` on invoices, `ALTER`, `DROP`, `DISABLE TRIGGER`, reading `_prisma_migrations` and `CREATE TABLE` are all refused (`42501`).
Not yet done: applying it to a real hosted database (needs the host, B6).
