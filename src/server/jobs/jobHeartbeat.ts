// Job heartbeat: a scheduled job that has silently stopped (the host's scheduler was disabled, the secret rotated, a deploy broke the endpoint)
// raises nothing by itself, because nothing runs to complain. So the jobs watch each other: alertOperators checks the other four, and
// checkIntegrity checks alertOperators (a ring: no job is unwatched).
//
// A job is "stale" when its last run STARTED more than STALE_FACTOR times its expected interval ago (a failed run still counts: the scheduler
// reached it, and its failure is recorded elsewhere). A job that has never run is not flagged (a fresh install, or no scheduler yet): Admin >
// Jobs shows "Never run" and the launch checklist covers the scheduler. One exception per stall (keyed by the last run it saw), emailed to
// OPS_ALERT_EMAIL once; closed by the system when the job runs again.

import { createHash } from "node:crypto";
import { loadConfig } from "../commerce/config";
import { inTransaction } from "../db/prisma";
import { enqueueEmail } from "../repositories/emailOutbox";
import { latestRuns } from "../repositories/jobRuns";
import { raiseException } from "../repositories/opsExceptions";
import type { JobContext, JobSummary } from "./index";

export const STALE_FACTOR = 5;
export const STALE_TYPE = "job_stale";
export const staleKeyPrefix = (job: string) => `${STALE_TYPE}:${job}:`;
const digest = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 8);

export async function checkJobHeartbeats(ctx: JobContext, watch: readonly { name: string; expectEveryMs: number }[]): Promise<JobSummary> {
  const now = ctx.now();
  const config = loadConfig(ctx.env);
  const last = await latestRuns(ctx.db, watch.map((w) => w.name));
  let stale = 0, raised = 0, recovered = 0, queued = 0;
  for (const w of watch) {
    const run = last.get(w.name);
    if (!run) continue;
    const overdue = now.getTime() - run.startedAt.getTime() > w.expectEveryMs * STALE_FACTOR;
    if (!overdue) {
      const r = await ctx.db.opsException.updateMany({ where: { type: STALE_TYPE, status: "open", dedupeKey: { startsWith: staleKeyPrefix(w.name) } }, data: { status: "resolved", resolvedAt: now, resolvedBy: "system", resolutionNote: "the job is running again" } });
      recovered += r.count;
      continue;
    }
    stale++;
    const minutes = Math.round((now.getTime() - run.startedAt.getTime()) / 60_000);
    const key = `${staleKeyPrefix(w.name)}${run.startedAt.getTime()}`;
    await inTransaction(ctx.db, async (tx) => {
      const created = await raiseException(tx, {
        type: STALE_TYPE,
        severity: "critical",
        summary: `The scheduled job "${w.name}" has not run for about ${minutes} minutes (it should run about every ${Math.round(w.expectEveryMs / 60_000)}). Check the host's scheduler and JOBS_SECRET (docs/JOBS.md). This closes itself when the job runs again.`,
        detail: { job: w.name, lastStartedAt: run.startedAt.toISOString(), minutes },
        dedupeKey: key,
      });
      if (!created) return;
      raised++;
      const subject = `Scheduled job "${w.name}" has stopped running`;
      const text = `The job "${w.name}" last started about ${minutes} minutes ago and should run about every ${Math.round(w.expectEveryMs / 60_000)}. Orders, emails or alerts that depend on it are not being processed.\n\nCheck the host's scheduler and the job secret (docs/JOBS.md), then see Admin > Jobs.\n`;
      for (const to of config.opsAlertEmails) if (await enqueueEmail(tx, { template: "job_stale_alert", to, subject, text, html: `<p>${text.replace(/\n\n/g, "</p><p>").replace(/\n/g, " ")}</p>`, dedupeKey: `job_stale_alert:${key}:${digest(to)}` }, now)) queued++;
    });
  }
  return { jobsWatched: watch.length, jobsStale: stale, staleRaised: raised, staleRecovered: recovered, staleEmailsQueued: queued };
}
