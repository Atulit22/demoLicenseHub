// An isolated, real PostgreSQL for integration tests. Each test file starts its own throw-away server
// (embedded-postgres: real PostgreSQL binaries, a temp data directory, a free port) and applies the real
// migration files, so repository code is tested against the actual schema, constraints and locking, not
// mocks. Nothing here touches DATABASE_URL or any developer database. Test-only: never imported by the app.

import EmbeddedPostgres from "embedded-postgres";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../../../generated/prisma/client";
import { setLogSink } from "../logger";

const MIGRATIONS_DIR = join(process.cwd(), "prisma", "migrations");

const isBusy = (e: unknown) => ["EBUSY", "EPERM", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException | null)?.code ?? "");

export const migrationNames = (): string[] => readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export interface TestDatabase {
  db: PrismaClient;
  url: string;
  /** Runs migration files in order (default: all). Pass a prefix of the list to stop early. */
  migrate(names?: readonly string[]): Promise<void>;
  /** Raw SQL, for constraint tests and for putting the database into a state Prisma would refuse. */
  sql(text: string, values?: unknown[]): Promise<pg.QueryResult>;
  /** Empties every table (not the migration history), so tests start from a known state. */
  reset(): Promise<void>;
  stop(): Promise<void>;
}

export async function startTestDatabase(options: { migrate?: boolean } = {}): Promise<TestDatabase> {
  setLogSink(() => {}); // expected warnings (rejected events, shortages) would only add noise; tests that assert on logs install their own sink
  const dir = mkdtempSync(join(tmpdir(), "licensehub-test-pg-"));
  const port = await freePort();
  // initdb on Windows would pick the system code page (WIN1252) and then refuse any character outside it, such as the check mark in
  // a product description. Production databases are UTF-8, so the tests are too.
  // io_method=sync: PostgreSQL 18's default (worker) starts separate I/O worker processes. On Windows, embedded-postgres stops the
  // server with `taskkill /f /t` and deletes the data directory the moment the postmaster exits; an I/O worker can outlive it,
  // still holding the directory (EBUSY on removal) and the inherited stderr pipe, so the test process never sees EOF and never
  // exits. The whole suite then hangs after every test has passed. Synchronous I/O has no such processes and is plenty for tests.
  const server = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "postgres", port, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "io_method=sync"], onLog: () => {}, onError: () => {} });
  await server.initialise();
  await server.start();
  await server.createDatabase("licensehub_test");
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/licensehub_test`;

  const admin = new pg.Pool({ connectionString: url, max: 2 });
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 10 }) });

  const applied = new Set<string>();
  const t: TestDatabase = {
    db,
    url,
    async migrate(names = migrationNames()) {
      for (const n of names) {
        if (applied.has(n)) continue;
        await admin.query(readFileSync(join(MIGRATIONS_DIR, n, "migration.sql"), "utf8"));
        applied.add(n);
      }
    },
    sql: (text, values) => admin.query(text, values),
    async reset() {
      const { rows } = await admin.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname='public'`);
      if (rows.length) await admin.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
    },
    async stop() {
      await db.$disconnect();
      await admin.end();
      try {
        await server.stop(); // also removes the data directory (persistent: false)
      } catch (e) {
        if (!isBusy(e)) throw e; // Windows can briefly hold files after the process exits; anything else is a real failure
      }
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch (e) {
        if (!isBusy(e)) throw e; // a throw-away temp directory that Windows still holds is litter, not a test failure
      }
    },
  };
  if (options.migrate !== false) await t.migrate();
  return t;
}
