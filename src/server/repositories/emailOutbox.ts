// The transactional email outbox. `enqueueEmail` takes the caller's transaction handle: the message exists if and only if the business
// change that caused it committed. `claimDue` hands a batch to ONE worker (FOR UPDATE SKIP LOCKED + a short lease), so two concurrent
// sender runs never deliver the same message; if the worker dies mid-send the lease lapses and another run retries it.
// Delivery is at-least-once in that crash window only; the outbox id is passed to the provider as a message key to make it idempotent.

import { inTransaction, isUniqueViolation, type Db, type PrismaClient } from "../db/prisma";
import { publicSellerDetails } from "../../lib/sellerDetails";
import { scrubMailError } from "../mail/scrub";
import { sellerFooter } from "../mail/templates";
import { getBusinessSettings } from "./business";
import { appendAudit, type AuditActor } from "./adminAudit";

export const MAX_ATTEMPTS = 8;
export const SEND_LEASE_MS = 5 * 60_000;

/** Retry delay after the Nth failed attempt: 1 min, 2, 4 ... capped at 6 hours. */
export const backoffMs = (attempts: number): number => Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 6 * 3_600_000);

export interface EmailDraft {
  template: string;
  to: string;
  subject: string;
  text: string;
  html?: string | null;
  /** Makes enqueueing idempotent: a second message with the same key is ignored. */
  dedupeKey?: string | null;
  orderId?: string | null;
}

/** Writes a message inside the caller's transaction. Returns false if `dedupeKey` was already enqueued. */
export async function enqueueEmail(db: Db, draft: EmailDraft, now: Date): Promise<boolean> {
  // A plain insert that violates the unique index aborts a surrounding PostgreSQL transaction, so look first; the index settles a race.
  if (draft.dedupeKey && (await db.emailOutbox.findUnique({ where: { dedupeKey: draft.dedupeKey }, select: { id: true } }))) return false;
  // The seller footer from Admin > Settings, read in the same transaction (see mail/templates.ts sellerFooter).
  const footer = sellerFooter(publicSellerDetails(await getBusinessSettings(db)));
  try {
    await db.emailOutbox.create({
      data: { template: draft.template, toEmail: draft.to.trim().toLowerCase(), subject: draft.subject, textBody: draft.text + footer.text, htmlBody: draft.html == null ? null : draft.html + footer.html, dedupeKey: draft.dedupeKey ?? null, orderId: draft.orderId ?? null, nextAttemptAt: now },
      select: { id: true },
    });
    return true;
  } catch (e) {
    if (draft.dedupeKey && isUniqueViolation(e, "dedupeKey")) return false;
    throw e;
  }
}

export interface ClaimedEmail {
  id: string;
  template: string;
  orderId: string | null;
  toEmail: string;
  subject: string;
  textBody: string;
  htmlBody: string | null;
  attempts: number;
}

/** Takes up to `limit` due messages (pending, or `sending` with a lapsed lease) and leases them to this worker. */
export function claimDue(client: PrismaClient, now: Date, limit: number): Promise<ClaimedEmail[]> {
  return inTransaction(client, async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "EmailOutbox"
      WHERE (status = 'pending' AND "nextAttemptAt" <= ${now})
         OR (status = 'sending' AND "lockedUntil" <= ${now})
      ORDER BY "nextAttemptAt", id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    if (due.length === 0) return [];
    const ids = due.map((r) => r.id);
    await tx.emailOutbox.updateMany({ where: { id: { in: ids } }, data: { status: "sending", lockedUntil: new Date(now.getTime() + SEND_LEASE_MS), attempts: { increment: 1 } } });
    return tx.emailOutbox.findMany({ where: { id: { in: ids } }, orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], select: { id: true, template: true, orderId: true, toEmail: true, subject: true, textBody: true, htmlBody: true, attempts: true } });
  });
}

export async function markSent(db: Db, id: string, providerMessageId: string, now: Date): Promise<void> {
  await db.emailOutbox.updateMany({ where: { id, status: "sending" }, data: { status: "sent", sentAt: now, lockedUntil: null, providerMessageId, lastError: null } });
}

/**
 * Records a failed attempt: retry later with backoff, or give up (`dead`) after MAX_ATTEMPTS.
 *
 * Only THIS claim is updated: the row must still be `sending` with the attempt count this worker claimed it at (every claim increments it).
 * If this worker's send outlived its lease, another worker may have reclaimed the message (a higher count) or already delivered it; then
 * nothing is changed and the answer is "superseded", so the caller neither counts a failure nor raises a dead-letter exception for a
 * message that is not dead.
 */
export async function markFailed(db: Db, id: string, attempts: number, error: string, now: Date): Promise<"retry" | "dead" | "superseded"> {
  const dead = attempts >= MAX_ATTEMPTS;
  const done = await db.emailOutbox.updateMany({
    where: { id, status: "sending", attempts },
    data: dead ? { status: "dead", lockedUntil: null, lastError: scrubMailError(error).slice(0, 300) } : { status: "pending", lockedUntil: null, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), lastError: scrubMailError(error).slice(0, 300) },
  });
  if (done.count === 0) return "superseded";
  return dead ? "dead" : "retry";
}

/**
 * The dedupe key of the exception raised when a message dies. It includes the attempt count, because a message an administrator sent again
 * can die a second time, and raiseException never raises a key it has seen before (open or resolved).
 */
export const deadEmailExceptionKey = (id: string, attempts: number): string => `email_dead:${id}:${attempts}`;

export type RetryDeadOutcome = "requeued" | "not_dead" | "not_found";

/**
 * An administrator sends a dead message again: it goes back to `pending`, due now, for ONE more attempt (the attempt count is kept, so a
 * further failure makes it dead again at once, with a new exception, rather than starting another eight-attempt cycle with backoff).
 * In one transaction: the status change (only from `dead`, so a concurrent retry changes nothing twice), the closing of this message's open
 * dead-letter exceptions, and the audit row. The body is not changed and the recipient is not shown.
 */
export function retryDeadEmail(client: PrismaClient, actor: AuditActor, id: string, reason: string, now: Date): Promise<RetryDeadOutcome> {
  return inTransaction(client, async (tx) => {
    const row = await tx.emailOutbox.findUnique({ where: { id }, select: { id: true, status: true, template: true, orderId: true, attempts: true } });
    if (!row) return "not_found";
    if (row.status !== "dead") return "not_dead";
    const moved = await tx.emailOutbox.updateMany({ where: { id, status: "dead" }, data: { status: "pending", nextAttemptAt: now, lockedUntil: null } });
    if (moved.count !== 1) return "not_dead";
    await tx.opsException.updateMany({
      where: { dedupeKey: { startsWith: `email_dead:${id}:` }, status: "open" },
      data: { status: "resolved", resolvedAt: now, resolvedBy: `admin:${actor.adminId}`, resolutionNote: `Sent again: ${reason}`.slice(0, 300) },
    });
    await appendAudit(tx, actor, { action: "email.retry", entityType: "EmailOutbox", entityId: id, metadata: { template: row.template, orderId: row.orderId, attempts: row.attempts, reason } });
    return "requeued";
  });
}

export async function outboxCounts(db: Db): Promise<{ pending: number; sending: number; dead: number }> {
  const [pending, sending, dead] = await Promise.all([db.emailOutbox.count({ where: { status: "pending" } }), db.emailOutbox.count({ where: { status: "sending" } }), db.emailOutbox.count({ where: { status: "dead" } })]);
  return { pending, sending, dead };
}

export interface OutboxRow {
  id: string;
  template: string;
  status: "pending" | "sending" | "sent" | "dead";
  attempts: number;
  orderId: string | null;
  createdAt: Date;
  sentAt: Date | null;
  nextAttemptAt: Date;
}

/**
 * The most recent outbox messages for Admin > Jobs, unsent ones first. Deliberately no recipient, subject, body or error text (a provider's
 * error can contain an address): the browser answers "what is stuck and why would it be", the row itself stays in the database.
 */
export async function recentOutbox(db: Db, limit = 25): Promise<OutboxRow[]> {
  const select = { id: true, template: true, status: true, attempts: true, orderId: true, createdAt: true, sentAt: true, nextAttemptAt: true } as const;
  const unsent = await db.emailOutbox.findMany({ where: { status: { not: "sent" } }, orderBy: { createdAt: "desc" }, take: limit, select });
  const sent = unsent.length >= limit ? [] : await db.emailOutbox.findMany({ where: { status: "sent" }, orderBy: { createdAt: "desc" }, take: limit - unsent.length, select });
  return [...unsent, ...sent] as OutboxRow[];
}
