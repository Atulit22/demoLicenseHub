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
  const server = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "postgres", port, persistent: false, onLog: () => {}, onError: () => {} });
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
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  if (options.migrate !== false) await t.migrate();
  return t;
}
