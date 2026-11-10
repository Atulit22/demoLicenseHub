-- Least-privilege runtime role for LicenseHub (docs/DATABASE.md, "Production access and roles"; roadmap T2).
--
-- WHAT: a group role `licensehub_app` that may read and write rows and nothing else. The application connects as a LOGIN role that is a
-- member of it, never as the owner of the tables. Because the app is not the owner it cannot TRUNCATE, ALTER, DROP or disable triggers, so
-- the append-only guarantees that today rest on triggers (AdminAuditLog, FulfilmentEvent, Invoice) can no longer be undone with the app's
-- own credentials. On those tables, and on LicenceAccessLog, the app also gets no UPDATE or DELETE at all (it never needs them; the
-- triggers stay as a second wall). It gets nothing on Prisma's migration history.
--
-- HOW TO RUN: as the role that owns the tables and runs `prisma migrate deploy` (the migrator), after EVERY migration deploy, because a
-- migration can add tables. It is idempotent: running it again changes nothing. It contains no password and creates no LOGIN role:
--
--     psql "$MIGRATOR_DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/roles.sql
--     -- once, by an administrator, with a password from your secret store (never commit it):
--     CREATE ROLE licensehub_app_login LOGIN PASSWORD '<secret>' IN ROLE licensehub_app;
--     -- then DATABASE_URL for the application uses licensehub_app_login; MIGRATOR_DATABASE_URL stays with the deploy pipeline.
--
-- Verified by src/server/db/roles.integration.ts: the whole purchase path runs as a member of this role, and every forbidden
-- statement is refused.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'licensehub_app') THEN
    CREATE ROLE licensehub_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

-- The schema may be used, not changed.
REVOKE CREATE ON SCHEMA public FROM licensehub_app;
GRANT USAGE ON SCHEMA public TO licensehub_app;

-- Rows only: no TRUNCATE, REFERENCES or TRIGGER privilege (and no ownership, so no ALTER or DROP).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO licensehub_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM licensehub_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO licensehub_app;

-- Append-only records: insert and read, never change or remove.
REVOKE UPDATE, DELETE ON "AdminAuditLog", "FulfilmentEvent", "Invoice", "LicenceAccessLog" FROM licensehub_app;

-- Prisma's own bookkeeping belongs to the migrator. (Only present on a database migrated by `prisma migrate`; skipped otherwise.)
DO $$
BEGIN
  IF to_regclass('public."_prisma_migrations"') IS NOT NULL THEN
    REVOKE ALL ON "_prisma_migrations" FROM licensehub_app;
  END IF;
END
$$;

-- Tables a later migration creates (as this same migrator role) get the row privileges automatically; re-running this script after the
-- migration still applies the revocations above to them.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO licensehub_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO licensehub_app;
