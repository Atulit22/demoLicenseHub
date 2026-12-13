// Background jobs. The host's scheduler (cron, a platform cron service, a systemd timer) calls
//   POST /api/internal/jobs/<name>      with   Authorization: Bearer <JOBS_SECRET>
// and each call runs one job once (docs/JOBS.md). No in-process timers: they do not survive serverless or multiple instances, and a
// scheduler is easier to see, pause and alert on. Every run is recorded in JobRun; a job that is still running is not started a second
// time (repositories/jobRuns.ts), so a slow run plus an impatient scheduler cannot overlap.
//
// A job is idempotent: running it twice, or two instances of it at once, does no harm (the work it does is guarded by row locks and
// status checks of its own). Overlap protection is an optimisation and a safety net, not the only defence.

import type { PrismaClient } from "../db/prisma";
import { log } from "../logger";
import type { PaymentProvider } from "../commerce/payment";
import type { MailTransport } from "../mail/transport";
import { finishJobRun, startJobRun } from "../repositories/jobRuns";
import { releaseExpiredReservations } from "../repositories/licences";
import { cancelExpiredUnpaidOrders } from "../repositories/orderCancellation";
import { settleStalePayments } from "./settleStalePayments";
import { reconcilePayments } from "./reconcilePayments";
import { sendEmails } from "./sendEmails";
import { checkIntegrity } from "./checkIntegrity";
import { alertOperators } from "./alertOperators";
import { everyText, JOB_INTERVAL_MINUTES } from "./schedule";

export interface JobContext {
  db: PrismaClient;
  now: () => Date;
  mail: MailTransport;
  /** The default payment provider (an unconfigured one refuses every call, which the jobs treat as "unknown"). */
  payments: PaymentProvider;
  /**
   * The provider recorded on a payment (several providers can be live: Stripe and PayPal). When absent, `payments` is used for every payment
   * whose provider key matches it, exactly as before.
   */
  providerFor?: (paymentProvider: string) => PaymentProvider;
  env: Record<string, string | undefined>;
}

/** Counts a job reports. Never personal data, keys or tokens (they are stored and shown in the admin console). */
export type JobSummary = Record<string, number>;

export interface JobDef {
  name: string;
  description: string;
  /** How often the scheduler should call it (documentation and the admin page; the scheduler owns the real schedule). */
  every: string;
  /** A run longer than this is considered dead and may be taken over. */
  leaseMs: number;
  run: (ctx: JobContext) => Promise<JobSummary>;
}

export const JOBS: readonly JobDef[] = [
  {
    name: "sendEmails",
    description: "Delivers queued transactional email (order, payment and licence notices) with retries and backoff.",
    every: everyText(JOB_INTERVAL_MINUTES.sendEmails),
    leaseMs: 5 * 60_000,
    run: sendEmails,
  },
  {
    name: "releaseExpiredReservations",
    description: "Cancels unpaid orders whose hold has run out (reason \"reservation expired\") and returns any other lapsed holds to stock.",
    every: everyText(JOB_INTERVAL_MINUTES.releaseExpiredReservations),
    leaseMs: 5 * 60_000,
    run: async (ctx) => {
      const cancelledOrders = await cancelExpiredUnpaidOrders(ctx.db, ctx.now());
      return { cancelledOrders, released: await releaseExpiredReservations(ctx.db, ctx.now()) };
    },
  },
  {
    name: "settleStalePayments",
    description: "Asks the payment provider about payments that were never settled, applies the answer, and gives up on any still open after 24 hours.",
    every: everyText(JOB_INTERVAL_MINUTES.settleStalePayments),
    leaseMs: 10 * 60_000,
    run: settleStalePayments,
  },
  {
    name: "reconcilePayments",
    description: "Compares recent payments with what Stripe or PayPal holds now (status, amount, refunded total) and raises any difference on Admin > Exceptions. Read-only towards the provider.",
    every: everyText(JOB_INTERVAL_MINUTES.reconcilePayments),
    leaseMs: 15 * 60_000,
    run: reconcilePayments,
  },
  {
    name: "checkIntegrity",
    description: "Read-only: checks that licences, orders and refunds are in no impossible state (no key sold twice, no over-refund ...) and raises any violation on Admin > Exceptions.",
    every: everyText(JOB_INTERVAL_MINUTES.checkIntegrity),
    leaseMs: 10 * 60_000,
    run: checkIntegrity,
  },
  {
    name: "alertOperators",
    description: "Emails the operators once when a product falls to its low-stock level (and raises it on Admin > Exceptions), and once for each new support ticket.",
    every: everyText(JOB_INTERVAL_MINUTES.alertOperators),
    leaseMs: 10 * 60_000,
    run: alertOperators,
  },
];

export const jobNamed = (name: string): JobDef | undefined => JOBS.find((j) => j.name === name);

export type JobOutcome = { status: "succeeded"; runId: string; summary: JobSummary } | { status: "failed"; runId: string; error: string } | { status: "skipped"; reason: "already_running" };

/** Runs one job once, recording the run. Never throws: a failing job is a recorded failure, not an unhandled error. */
export async function runJob(job: JobDef, trigger: "schedule" | "manual", ctx: JobContext): Promise<JobOutcome> {
  const startedAt = ctx.now();
  const run = await startJobRun(ctx.db, job.name, trigger, startedAt, job.leaseMs);
  if (!run) return { status: "skipped", reason: "already_running" };
  try {
    const summary = await job.run(ctx);
    await finishJobRun(ctx.db, run.id, { ok: true, summary }, startedAt, ctx.now());
    return { status: "succeeded", runId: run.id, summary };
  } catch (e) {
    const error = `${e instanceof Error ? e.name : "Error"}: ${e instanceof Error ? e.message : "unknown"}`.slice(0, 200);
    log("error", "job.failed", { job: job.name, error });
    await finishJobRun(ctx.db, run.id, { ok: false, error }, startedAt, ctx.now()).catch(() => undefined);
    return { status: "failed", runId: run.id, error };
  }
}
