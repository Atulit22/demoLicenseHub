// The one Prisma client for the application. Server-only: never import this from a component (a test
// enforces it). A client owns a connection pool, so the process shares a single instance, stored on
// globalThis so Next.js hot reload does not open a new pool on every edit. It is created on first use,
// so importing this file (or building the app) never needs a database. The connection string comes from
// DATABASE_URL, which is a server variable: it is never a NEXT_PUBLIC_* value.

import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../../../generated/prisma/client";

export { Prisma, PrismaClient };

/** Either the client or a transaction handle. Repositories accept both, so they compose into one transaction. */
export type Db = PrismaClient | Prisma.TransactionClient;

const globalForDb = globalThis as unknown as { __licensehubDb?: PrismaClient };

export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export function getDb(): PrismaClient {
  if (!globalForDb.__licensehubDb) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    globalForDb.__licensehubDb = createPrismaClient(connectionString);
  }
  return globalForDb.__licensehubDb;
}

const SERIALIZATION_FAILURE = "P2034"; // Prisma: transaction failed due to a write conflict or a deadlock

/**
 * Runs `fn` in one database transaction. The default isolation (read committed) plus row locks taken by the
 * repositories (`FOR UPDATE`) is what serialises competing writers; a deadlock or write conflict is retried
 * a couple of times before it is reported.
 */
export async function inTransaction<T>(db: PrismaClient, fn: (tx: Prisma.TransactionClient) => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await db.$transaction(fn, { timeout: 15_000, maxWait: 5_000 });
    } catch (e) {
      if (i < attempts && e instanceof Prisma.PrismaClientKnownRequestError && e.code === SERIALIZATION_FAILURE) continue;
      throw e;
    }
  }
}

/** True for a unique-constraint violation, optionally on a given constraint/field name. */
export function isUniqueViolation(e: unknown, target?: string): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return false;
  if (!target) return true;
  const meta = e.meta as { target?: unknown; constraint?: unknown } | undefined;
  return JSON.stringify(meta ?? {}).includes(target) || e.message.includes(target);
}
