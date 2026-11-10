// The outbox sender: claims due messages, hands each to the mail transport, and records the result. A failure is never lost: the message
// goes back to `pending` with exponential backoff and, after MAX_ATTEMPTS, to `dead`: counted on Admin > Jobs and raised on Admin > Exceptions,
// where an administrator can send it again (repositories/emailOutbox.ts retryDeadEmail). Never silently dropped.

import { log } from "../logger";
import { claimDue, deadEmailExceptionKey, markFailed, markSent, outboxCounts, type ClaimedEmail } from "../repositories/emailOutbox";
import { raiseException } from "../repositories/opsExceptions";
import type { JobContext, JobSummary } from "./index";

const BATCH = 25;
const MAX_BATCHES = 8;

export async function sendEmails(ctx: JobContext): Promise<JobSummary> {
  // With no provider configured nothing is claimed, so no message is counted as an attempt or marked failed: it simply waits.
  if (!ctx.mail.delivers) {
    log("warn", "email.outbox_not_delivering", { reason: "no mail provider configured" });
    return { sent: 0, retried: 0, dead: 0, notDelivering: 1, ...(await backlog(ctx)) };
  }
  let sent = 0, retried = 0, dead = 0;
  for (let b = 0; b < MAX_BATCHES; b++) {
    const batch = await claimDue(ctx.db, ctx.now(), BATCH);
    if (batch.length === 0) break;
    for (const m of batch) {
      try {
        const { providerMessageId } = await ctx.mail.send({ messageKey: m.id, to: m.toEmail, subject: m.subject, text: m.textBody, html: m.htmlBody });
        await markSent(ctx.db, m.id, providerMessageId, ctx.now());
        sent++;
      } catch (e) {
        const outcome = await markFailed(ctx.db, m.id, m.attempts, `${e instanceof Error ? e.name : "Error"}: ${e instanceof Error ? e.message : "unknown"}`, ctx.now());
        if (outcome === "dead") {
          dead++;
          log("error", "email.dead", { id: m.id, attempts: m.attempts });
          await raiseDeadLetter(ctx, m);
        } else if (outcome === "retry") retried++;
        else log("warn", "email.claim_superseded", { id: m.id, attempts: m.attempts }); // another worker took the message over; its outcome stands
      }
    }
    if (batch.length < BATCH) break;
  }
  return { sent, retried, dead, notDelivering: 0, ...(await backlog(ctx)) };
}

/**
 * A message that will not be tried again is a problem for a person (for example a customer who is never told their licence is ready), so it
 * goes on Admin > Exceptions, where it can be sent again. The exception names the template and the order, never the recipient or the
 * provider's error text (which can contain addresses); both stay on the outbox row. A failure to raise it is logged, never thrown: the
 * message is already safely `dead` and still counted on Admin > Jobs.
 */
async function raiseDeadLetter(ctx: JobContext, m: ClaimedEmail): Promise<void> {
  await raiseException(ctx.db, {
    type: "email_dead",
    severity: "warning",
    summary: `An email (${m.template.slice(0, 60)}) could not be delivered after ${m.attempts} attempts and will not be tried again. Fix the mail provider problem (Admin > Jobs shows the backlog), then send it again from here.`,
    orderId: m.orderId,
    detail: { outboxId: m.id, template: m.template.slice(0, 60), attempts: m.attempts },
    dedupeKey: deadEmailExceptionKey(m.id, m.attempts),
  }).catch((e: unknown) => log("error", "email.dead_exception_failed", { id: m.id, error: e instanceof Error ? e.name : "unknown" }));
}

/** What is still waiting after this run (so the admin page can show a growing queue or dead letters). */
async function backlog(ctx: JobContext): Promise<JobSummary> {
  const c = await outboxCounts(ctx.db);
  return { backlogPending: c.pending, backlogSending: c.sending, backlogDead: c.dead };
}
