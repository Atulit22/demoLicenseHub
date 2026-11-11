// Extra Prisma clients with a chosen pool size, on a test database's URL. Test infrastructure only (the load test compares pool sizes:
// src/server/load/k2.load.ts). Never imported by the application.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client";

export function clientWithPool(connectionString: string, max: number): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max }) });
}

export type { PrismaClient };
