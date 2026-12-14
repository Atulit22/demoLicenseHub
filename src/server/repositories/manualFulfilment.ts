// MANUAL FULFILMENT WITHOUT STORED KEYS (docs/MANUAL-FULFILMENT.md).
//
// Tresbizz cannot pre-load a licence key for every product, so for a paid order the team obtains the key, EMAILS IT TO THE CUSTOMER THEMSELVES
// and then records that here. Nothing in this file creates, stores, reads or sends a licence key, and nothing calls it from payment
// confirmation: only an administrator with the orders:manage permission reaches it (src/server/admin/api.ts manualFulfilmentPost).
//
//   saveFulfilmentNotes   internal note + "activation required" flag, at any time on a paid order, without changing its status
//   startProcessing       paid -> processing (fulfilment "processing"): "someone is working on it"
//   markFulfilledManually processing/paid -> fulfilled, only after the team confirms the licence was delivered; records who, when, the note
//                         and whether activation was required. Idempotent: a second call changes nothing.
//
// Every change is written in one transaction together with its append-only audit record and fulfilment event. The existing key-inventory path
// (repositories/licences.ts fulfilOrder) still serves products that DO have stored keys.

import { inTransaction, type PrismaClient } from "../db/prisma";
import { setFulfilmentStatus, transitionOrder } from "../commerce/order";
import { appendAudit, type AuditActor } from "./adminAudit";
import { recordFulfilmentEvents, recordReleases } from "./fulfilmentEvents";
import { getOrderById, lockOrder, persistOrderChange } from "./orders";
import { enqueueEmail } from "./emailOutbox";
import { orderFulfilledManualEmail } from "../mail/templates";

export type ManualFulfilmentOutcome =
  | { ok: true; already: boolean; status: string; fulfilmentStatus: string }
  | { ok: false; code: "order_not_found" | "order_not_ready" | "unpaid" | "activation_not_recorded"; message?: string };

const actorId = (a: AuditActor) => `admin:${a.adminId}`;

/** A paid order the team can work on: payment confirmed, not cancelled, failed or refunded. */
const WORKABLE = new Set(["paid", "processing"]);

export function saveFulfilmentNotes(client: PrismaClient, actor: AuditActor, orderId: string, input: { note: string | null; activationRequired: boolean | null }, now: Date): Promise<ManualFulfilmentOutcome> {
  return inTransaction(client, async (tx): Promise<ManualFulfilmentOutcome> => {
    await lockOrder(tx, orderId);
    const order = await getOrderById(tx, orderId);
    if (!order) return { ok: false, code: "order_not_found" };
    if (order.paymentStatus !== "paid") return { ok: false, code: "unpaid", message: "notes are kept for paid orders" };
    await tx.order.update({ where: { id: orderId }, data: { fulfilmentNote: input.note, activationRequired: input.activationRequired } });
    await appendAudit(tx, actor, { action: "order.fulfilment_note", entityType: "Order", entityId: orderId, metadata: { orderNumber: order.orderNumber, activationRequired: input.activationRequired, noteLength: input.note?.length ?? 0, at: now.toISOString() } });
    return { ok: true, already: false, status: order.status, fulfilmentStatus: order.fulfilmentStatus };
  });
}

export function startProcessing(client: PrismaClient, actor: AuditActor, orderId: string, now: Date): Promise<ManualFulfilmentOutcome> {
  return inTransaction(client, async (tx): Promise<ManualFulfilmentOutcome> => {
    await lockOrder(tx, orderId);
    const before = await getOrderById(tx, orderId);
    if (!before) return { ok: false, code: "order_not_found" };
    if (before.paymentStatus !== "paid") return { ok: false, code: "unpaid" };
    if (before.status === "processing") return { ok: true, already: true, status: before.status, fulfilmentStatus: before.fulfilmentStatus };
    if (before.status !== "paid") return { ok: false, code: "order_not_ready", message: `order is ${before.status}` };
    let after = transitionOrder(before, "processing", { id: actorId(actor) }, "manual fulfilment started", now);
    after = setFulfilmentStatus(after, "processing");
    await persistOrderChange(tx, before, after);
    await appendAudit(tx, actor, { action: "order.processing", entityType: "Order", entityId: orderId, metadata: { orderNumber: before.orderNumber } });
    return { ok: true, already: false, status: after.status, fulfilmentStatus: after.fulfilmentStatus };
  });
}

export function markFulfilledManually(
  client: PrismaClient,
  actor: AuditActor,
  orderId: string,
  input: { note: string | null; activationRequired: boolean },
  now: Date,
  siteUrl: string | null = null,
): Promise<ManualFulfilmentOutcome> {
  return inTransaction(client, async (tx): Promise<ManualFulfilmentOutcome> => {
    await lockOrder(tx, orderId);
    const before = await getOrderById(tx, orderId);
    if (!before) return { ok: false, code: "order_not_found" };
    if (before.fulfilmentStatus === "fulfilled") return { ok: true, already: true, status: before.status, fulfilmentStatus: before.fulfilmentStatus };
    if (before.paymentStatus !== "paid") return { ok: false, code: "unpaid", message: "an order is fulfilled only after its payment is confirmed" };
    if (!WORKABLE.has(before.status)) return { ok: false, code: "order_not_ready", message: `order is ${before.status}` };

    let after = before;
    if (after.status === "paid") after = transitionOrder(after, "processing", { id: actorId(actor) }, "manual fulfilment started", now);
    if (after.fulfilmentStatus === "unfulfilled" || after.fulfilmentStatus === "failed") after = setFulfilmentStatus(after, "processing");
    after = transitionOrder(setFulfilmentStatus(after, "fulfilled"), "fulfilled", { id: actorId(actor) }, "licence delivered manually by the team", now);
    await persistOrderChange(tx, before, after);
    await tx.order.update({ where: { id: orderId }, data: { fulfilmentNote: input.note, activationRequired: input.activationRequired, fulfilledAt: now, fulfilledBy: actorId(actor) } });

    // A product that does have stored keys may have had some held for this order at checkout; manual delivery assigns none of them, so give them back.
    const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: { in: after.items.map((i) => i.id) }, status: "reserved" }, select: { id: true, reservedForOrderItemId: true } });
    if (held.length) {
      await tx.licenceInventory.updateMany({ where: { id: { in: held.map((k) => k.id) }, status: "reserved" }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
      await recordReleases(tx, held, "order fulfilled manually (no stored key assigned)", actorId(actor));
    }
    await recordFulfilmentEvents(tx, [{ orderId, type: "order_fulfilled", actor: actorId(actor), detail: { manual: true, activationRequired: input.activationRequired, items: after.items.length } }]);
    await appendAudit(tx, actor, { action: "order.fulfil_manual", entityType: "Order", entityId: orderId, metadata: { orderNumber: before.orderNumber, activationRequired: input.activationRequired, fulfilledAt: now.toISOString(), noteLength: input.note?.length ?? 0 } });
    // Customer notification, queued in the same transaction (it exists only if the order really became fulfilled). Deduped per order, so a
    // repeated click or retry cannot send a second one. It never contains a licence key.
    const customer = await tx.customer.findUnique({ where: { id: after.customerId }, select: { email: true } });
    if (customer) {
      const mail = orderFulfilledManualEmail({ orderNumber: after.orderNumber, totalCents: after.totalCents, currency: after.currency }, siteUrl);
      await enqueueEmail(tx, { template: "order_fulfilled", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `order-fulfilled:${orderId}`, orderId }, now);
    }
    return { ok: true, already: false, status: after.status, fulfilmentStatus: after.fulfilmentStatus };
  });
}
