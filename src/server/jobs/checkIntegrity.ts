// The integrity check: runs every invariant in repositories/integrity.ts against the live database. READ-ONLY on business data: it fixes
// nothing (an impossible state needs a person to understand how it arose), it only raises it on Admin > Exceptions:
//
//   - one critical exception per failing check, deduplicated on the exact set of offending rows: the same problem seen every hour stays one
//     row; a different set (it got worse, or it came back after being resolved) is raised again;
//   - when a check is clean again, its open exceptions are closed by the system with a note.
//
// The detail holds the check, the count and up to 20 row ids. Ids are internal references, never a key, an email address or card data.

import { createHash } from "node:crypto";
import { log } from "../logger";
import { findIntegrityViolations, INTEGRITY_CHECKS } from "../repositories/integrity";
import { raiseException } from "../repositories/opsExceptions";
import { checkJobHeartbeats } from "./jobHeartbeat";
import { JOB_INTERVAL_MINUTES } from "./schedule";
import type { JobContext, JobSummary } from "./index";

export const integrityKeyPrefix = (checkKey: string) => `integrity:${checkKey}:`;
const digest = (ids: string[]) => createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 32);

export async function checkIntegrity(ctx: JobContext): Promise<JobSummary> {
  const now = ctx.now();
  const violations = await findIntegrityViolations(ctx.db);
  const failing = new Set(violations.map((v) => v.check.key));
  let raised = 0;
  for (const v of violations) {
    log("error", "integrity.violation", { check: v.check.key, count: v.ids.length });
    const created = await raiseException(ctx.db, {
      type: "integrity_violation",
      severity: "critical",
      summary: `Integrity check failed: ${v.check.name} (${v.ids.length} row${v.ids.length === 1 ? "" : "s"}). The data is in a state the application should never produce. Nothing was changed automatically: find out how it happened before correcting it (docs/OPERATIONS.md, "Integrity check").`,
      detail: { check: v.check.key, count: v.ids.length, ids: v.ids.slice(0, 20) },
      dedupeKey: `${integrityKeyPrefix(v.check.key)}${digest(v.ids)}`,
    });
    if (created) raised++;
  }
  // A check that passes again closes what it raised before.
  let closed = 0;
  for (const c of INTEGRITY_CHECKS) {
    if (failing.has(c.key)) continue;
    const r = await ctx.db.opsException.updateMany({
      where: { type: "integrity_violation", status: "open", dedupeKey: { startsWith: integrityKeyPrefix(c.key) } },
      data: { status: "resolved", resolvedAt: now, resolvedBy: "system", resolutionNote: "the integrity check passes again" },
    });
    closed += r.count;
  }
  // alertOperators is watched here (it watches the other four): see jobHeartbeat.ts.
  const heartbeat = await checkJobHeartbeats(ctx, [{ name: "alertOperators", expectEveryMs: JOB_INTERVAL_MINUTES.alertOperators * 60_000 }]);
  return { checks: INTEGRITY_CHECKS.length, failing: violations.length, raised, closed, ...heartbeat };
}
