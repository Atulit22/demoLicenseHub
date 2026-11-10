// "Can the database be in an impossible state?" Test-side wrapper: used after every step of the lifecycle tests. The checks themselves
// live in src/server/repositories/integrity.ts, so the same SQL also runs in production as the `checkIntegrity` job.

import { findIntegrityViolations } from "../repositories/integrity";
import type { TestDatabase } from "./testdb";

/** Returns a description of every violated invariant (empty when the data is consistent). */
export async function inventoryViolations(t: TestDatabase): Promise<string[]> {
  return (await findIntegrityViolations(t.db)).map((v) => `${v.check.name}: ${v.ids.length} (${v.ids.slice(0, 3).join(", ")})`);
}
