// The job ledger. A run is a row: inserted `running` when it starts, closed when it ends. The partial unique index
// JobRun_one_running_per_job allows only one running row per job, so overlap protection needs no long-lived lock or connection (which
// would not survive a pooled or serverless database anyway). A run that died leaves a `running` row; once its lease lapses the next
// trigger marks it failed and takes over.

import { isUniqueViolation, type Db, type Prisma } from "../db/prisma";
import { paged, skipTake, type Paged, type PageRequest } from "../admin/paging";

export interface JobRunRow {
  id: string;
  jobName: string;
  trigger: string;
  status: "running" | "succeeded" | "failed";
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
  summary: Prisma.JsonValue;
  error: string | null;
}

const runSelect = { id: true, jobName: true, trigger: true, status: true, startedAt: true, finishedAt: true, durationMs: true, summary: true, error: true } as const;

/** Starts a run, or returns null when the job is already running (a live lease). Lapsed leases are closed as failed first. */
export async function startJobRun(db: Db, jobName: string, trigger: string, now: Date, leaseMs: number): Promise<{ id: string } | null> {
  await db.jobRun.updateMany({
    where: { jobName, status: "running", leaseUntil: { lte: now } },
    data: { status: "failed", finishedAt: now, error: "lease expired: the previous run did not finish" },
  });
  try {
    return await db.jobRun.create({ data: { jobName, trigger, startedAt: now, leaseUntil: new Date(now.getTime() + leaseMs) }, select: { id: true } });
  } catch (e) {
    if (isUniqueViolation(e)) return null;
    throw e;
  }
}

export async function finishJobRun(db: Db, id: string, outcome: { ok: true; summary: Record<string, number> } | { ok: false; error: string }, startedAt: Date, now: Date): Promise<void> {
  const durationMs = Math.max(0, now.getTime() - startedAt.getTime());
  await db.jobRun.update({
    where: { id },
    data: outcome.ok ? { status: "succeeded", finishedAt: now, durationMs, summary: outcome.summary } : { status: "failed", finishedAt: now, durationMs, error: outcome.error.slice(0, 500) },
  });
}

export async function listJobRuns(db: Db, page: PageRequest, jobName?: string): Promise<Paged<JobRunRow>> {
  const where = jobName ? { jobName } : {};
  const [rows, total] = await Promise.all([
    db.jobRun.findMany({ where, orderBy: [{ startedAt: "desc" }, { id: "desc" }], ...skipTake(page), select: runSelect }),
    db.jobRun.count({ where }),
  ]);
  return paged(rows, total, page);
}

/** The most recent run of each of the named jobs (for the status panel). */
export async function latestRuns(db: Db, jobNames: readonly string[]): Promise<Map<string, JobRunRow>> {
  const rows = await Promise.all(jobNames.map((jobName) => db.jobRun.findFirst({ where: { jobName }, orderBy: { startedAt: "desc" }, select: runSelect })));
  return new Map(rows.flatMap((r) => (r ? [[r.jobName, r] as const] : [])));
}
