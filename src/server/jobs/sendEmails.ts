// The outbox sender: claims due messages, hands each to the mail transport, and records the result. A failure is never lost: the message
// goes back to `pending` with exponential backoff and, after MAX_ATTEMPTS, to `dead` (visible in the admin console, not silently dropped).

import { log } from "../logger";
import { claimDue, markFailed, markSent, outboxCounts } from "../repositories/emailOutbox";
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
        } else retried++;
      }
    }
    if (batch.length < BATCH) break;
  }
  return { sent, retried, dead, notDelivering: 0, ...(await backlog(ctx)) };
}

/** What is still waiting after this run (so the admin page can show a growing queue or dead letters). */
async function backlog(ctx: JobContext): Promise<JobSummary> {
  const c = await outboxCounts(ctx.db);
  return { backlogPending: c.pending, backlogSending: c.sending, backlogDead: c.dead };
}
