// The transactional email outbox. `enqueueEmail` takes the caller's transaction handle: the message exists if and only if the business
// change that caused it committed. `claimDue` hands a batch to ONE worker (FOR UPDATE SKIP LOCKED + a short lease), so two concurrent
// sender runs never deliver the same message; if the worker dies mid-send the lease lapses and another run retries it.
// Delivery is at-least-once in that crash window only; the outbox id is passed to the provider as a message key to make it idempotent.

import { inTransaction, isUniqueViolation, type Db, type PrismaClient } from "../db/prisma";
import { publicSellerDetails } from "../../lib/sellerDetails";
import { sellerFooter } from "../mail/templates";
import { getBusinessSettings } from "./business";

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
    return tx.emailOutbox.findMany({ where: { id: { in: ids } }, orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], select: { id: true, toEmail: true, subject: true, textBody: true, htmlBody: true, attempts: true } });
  });
}

export async function markSent(db: Db, id: string, providerMessageId: string, now: Date): Promise<void> {
  await db.emailOutbox.updateMany({ where: { id, status: "sending" }, data: { status: "sent", sentAt: now, lockedUntil: null, providerMessageId, lastError: null } });
}

/** Records a failed attempt: retry later with backoff, or give up (`dead`) after MAX_ATTEMPTS. */
export async function markFailed(db: Db, id: string, attempts: number, error: string, now: Date): Promise<"retry" | "dead"> {
  const dead = attempts >= MAX_ATTEMPTS;
  await db.emailOutbox.updateMany({
    where: { id, status: "sending" },
    data: dead ? { status: "dead", lockedUntil: null, lastError: error.slice(0, 300) } : { status: "pending", lockedUntil: null, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), lastError: error.slice(0, 300) },
  });
  return dead ? "dead" : "retry";
}

export async function outboxCounts(db: Db): Promise<{ pending: number; sending: number; dead: number }> {
  const [pending, sending, dead] = await Promise.all([db.emailOutbox.count({ where: { status: "pending" } }), db.emailOutbox.count({ where: { status: "sending" } }), db.emailOutbox.count({ where: { status: "dead" } })]);
  return { pending, sending, dead };
}
