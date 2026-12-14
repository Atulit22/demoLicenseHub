// The customer emails of ONE order, as separate stages with their own tracking (manual fulfilment):
//
//   payment_received  automatic receipt, queued in the payment transaction (repositories/payments.ts holdForReview)
//   welcome           sent by STAFF on request from the order page (sendWelcomeEmail below), after reviewing the order
//   licence_ready     queued by fulfilOrder when staff select the key(s) and approve (repositories/licences.ts)
//
// All three are rows of the one EmailOutbox, so status, attempts, timestamps, retry with backoff and the dead-letter handling are the existing
// outbox mechanics and nothing is duplicated. Each stage has its own dedupe key, so one stage can never be sent twice and a stage never
// suppresses another. A welcome email is NOT a gate: staff can approve a key without it, and sending it never assigns or delivers anything.

import { inTransaction, type Db, type PrismaClient } from "../db/prisma";
import { welcomeEmail } from "../mail/templates";
import { appendAudit, type AuditActor } from "./adminAudit";
import { enqueueEmail } from "./emailOutbox";
import { getOrderById, lockOrder } from "./orders";

export const EMAIL_STAGES = [
  { template: "payment_received", label: "Payment received (automatic receipt)" },
  { template: "welcome", label: "Welcome email (sent by the team)" },
  { template: "licence_ready", label: "Licence ready (sent when the licence is assigned)" },
  { template: "team_new_order", label: "Team notification (new order, to the Tresbizz sales mailbox)" },
  { template: "order_fulfilled", label: "Order fulfilled (sent when the team records manual delivery)" },
] as const;

export type EmailStageTemplate = (typeof EMAIL_STAGES)[number]["template"];

export const welcomeDedupeKey = (orderId: string): string => `welcome:${orderId}`;

export interface EmailStage {
  template: EmailStageTemplate;
  label: string;
  /** "not_sent" = nothing queued yet; otherwise the outbox status. `dead` = gave up after the maximum attempts (an administrator can send it again). */
  status: "not_sent" | "pending" | "sending" | "sent" | "dead";
  /** The outbox row, for the retry action; null when nothing was queued. */
  outboxId: string | null;
  attempts: number;
  queuedAt: Date | null;
  sentAt: Date | null;
  nextAttemptAt: Date | null;
}

/**
 * The state of each email stage of an order. Never includes the recipient, the subject, the body or the provider's error text (an error can
 * contain an address); those stay on the outbox row.
 */
export async function getOrderEmailStages(db: Db, orderId: string): Promise<EmailStage[]> {
  const rows = await db.emailOutbox.findMany({
    where: { orderId, template: { in: EMAIL_STAGES.map((s) => s.template) } },
    orderBy: { createdAt: "desc" },
    select: { id: true, template: true, status: true, attempts: true, createdAt: true, sentAt: true, nextAttemptAt: true },
  });
  return EMAIL_STAGES.map((s) => {
    const r = rows.find((x) => x.template === s.template); // newest first
    return r
      ? { template: s.template, label: s.label, status: r.status, outboxId: r.id, attempts: r.attempts, queuedAt: r.createdAt, sentAt: r.sentAt, nextAttemptAt: r.nextAttemptAt }
      : { template: s.template, label: s.label, status: "not_sent", outboxId: null, attempts: 0, queuedAt: null, sentAt: null, nextAttemptAt: null };
  });
}

export type WelcomeOutcome =
  | { ok: true; already: boolean; stage: EmailStage }
  | { ok: false; code: "order_not_found" | "order_not_ready" | "no_recipient"; message?: string };

/** Only an order that has been paid can be welcomed: not an unpaid, failed, cancelled or refunded one. */
const WELCOMABLE = new Set(["paid", "processing", "fulfilled"]);

/**
 * Staff queue the welcome email of a paid order. Idempotent: a second request (a double click, a retry after a network error, a second staff
 * member) finds the first message and queues nothing (`already: true`), so the customer is never welcomed twice. A message that failed for
 * good is sent again through the existing outbox retry (POST /api/admin/email-outbox/<id>/retry), not by queueing a second one.
 * The queued message and the audit record are written in ONE transaction: no audit without a message, no message without an audit.
 * It assigns nothing and delivers nothing: the licence is a different stage.
 */
export function sendWelcomeEmail(client: PrismaClient, actor: AuditActor, orderId: string, reason: string, now: Date, siteUrl: string | null): Promise<WelcomeOutcome> {
  return inTransaction(client, async (tx): Promise<WelcomeOutcome> => {
    await lockOrder(tx, orderId);
    const order = await getOrderById(tx, orderId);
    if (!order) return { ok: false, code: "order_not_found" };
    if (!WELCOMABLE.has(order.status)) return { ok: false, code: "order_not_ready", message: `order is ${order.status}` };
    const customer = await tx.customer.findUnique({ where: { id: order.customerId }, select: { email: true } });
    if (!customer) return { ok: false, code: "no_recipient" };

    const mail = welcomeEmail({ orderNumber: order.orderNumber, totalCents: order.totalCents, currency: order.currency }, siteUrl);
    const queued = await enqueueEmail(tx, { template: "welcome", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: welcomeDedupeKey(orderId), orderId }, now);
    if (queued) {
      await appendAudit(tx, actor, { action: "order.welcome_email", entityType: "Order", entityId: orderId, metadata: { orderNumber: order.orderNumber, template: "welcome", reason } });
    }
    const stage = (await getOrderEmailStages(tx, orderId)).find((s) => s.template === "welcome")!;
    return { ok: true, already: !queued, stage };
  });
}
