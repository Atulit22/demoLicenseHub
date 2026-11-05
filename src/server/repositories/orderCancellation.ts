// Order cancellation: ONE rule set for the customer and the administrator.
//
// An order may be cancelled only while NOTHING has been paid and nothing is in flight:
//   status "pending" (a payment has never been started), paymentStatus "unpaid", fulfilment "unfulfilled", and no payment row
//   that is pending, authorized or paid. A "payment_pending" order has a live provider payment that a webhook could still
//   capture, so it is refused (the customer waits for it to fail, or an administrator handles it once a real provider exists).
//   A paid order is never cancelled; money leaves through the refund workflow only.
//
// Everything happens under the order row lock in one transaction: the state check, the status change with its event, the release
// of the reserved keys (persistOrderChange) and, for an administrator, the audit record. A second call finds the order already
// cancelled and returns `already: true` without touching anything, so a double click or a retry can neither release keys twice
// nor write a second event. `cancelled` is final in the state machine: there is no reopen, so cancelling cannot be used to cycle stock.

import { inTransaction, type PrismaClient } from "../db/prisma";
import { transitionOrder, type Order } from "../commerce/order";
import { addCartItem, getOrCreateCart } from "./carts";
import { RESERVATION_TTL_MS } from "./reservations";
import { appendAudit, type AuditActor } from "./adminAudit";
import { lockOrder, orderSelect, persistOrderChange, toDomainOrder } from "./orders";

export type CancelActor = { kind: "customer"; customerId: string } | { kind: "admin"; audit: AuditActor } | { kind: "system" };

export type CancelRefusal = "order_paid" | "payment_in_progress" | "order_in_fulfilment" | "order_closed";
export type CancelOutcome =
  | { ok: true; order: Order; already: boolean }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "not_cancellable"; reason: CancelRefusal };

const OPEN_PAYMENT = ["pending", "authorized", "paid"] as const;

export function cancelOrder(client: PrismaClient, input: { orderId: string; actor: CancelActor; reason: string | null; now: Date }): Promise<CancelOutcome> {
  const { actor } = input;
  return inTransaction(client, async (tx): Promise<CancelOutcome> => {
    await lockOrder(tx, input.orderId);
    const row = await tx.order.findUnique({ where: { id: input.orderId }, select: orderSelect });
    // Someone else's order is indistinguishable from a missing one.
    if (!row || (actor.kind === "customer" && row.customerId !== actor.customerId)) return { ok: false, code: "not_found" };
    const before = toDomainOrder(row);
    if (before.status === "cancelled") return { ok: true, order: before, already: true };

    const refuse = (reason: CancelRefusal): CancelOutcome => ({ ok: false, code: "not_cancellable", reason });
    if (before.paymentStatus === "paid" || before.paymentStatus === "refunded" || before.paymentStatus === "partially_refunded") return refuse("order_paid");
    if (before.status === "payment_pending" || before.paymentStatus === "pending" || before.paymentStatus === "authorized") return refuse("payment_in_progress");
    if (before.status !== "pending" || before.paymentStatus !== "unpaid") return refuse("order_closed");
    if (before.fulfilmentStatus !== "unfulfilled") return refuse("order_in_fulfilment");
    if ((await tx.payment.count({ where: { orderId: before.id, status: { in: [...OPEN_PAYMENT] } } })) > 0) return refuse("payment_in_progress");

    const who = actor.kind === "customer" ? `customer:${actor.customerId}` : actor.kind === "admin" ? `admin:${actor.audit.adminId}` : "system";
    const reason = input.reason?.trim() || (actor.kind === "customer" ? "cancelled by customer" : actor.kind === "admin" ? "cancelled by administrator" : "cancelled by the system");
    const after = transitionOrder(before, "cancelled", { id: who }, reason, input.now);
    await persistOrderChange(tx, before, after); // releases the reserved keys and writes the status event
    if (actor.kind === "admin") {
      await appendAudit(tx, actor.audit, { action: "order.cancel", entityType: "Order", entityId: before.id, metadata: { orderNumber: before.orderNumber, from: before.status, to: "cancelled", reason } });
    }
    return { ok: true, order: after, already: false };
  });
}

// ---------- put an unpaid order's items back in the basket ----------

export type RestoreOutcome =
  | { ok: true; restored: number; cancelled: boolean }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "order_paid" };

/**
 * The customer left the payment page (or the payment failed) and wants their basket back. The order's items go back into the customer's
 * cart. Only a line the cart does not already hold is added, so repeating the call never doubles a quantity. An order nothing has been
 * paid for and no payment was started on is cancelled at the same time, which returns its held keys to stock straight away; an order
 * with a payment in flight is left alone (it settles or expires on its own), but its items still come back. A paid order is refused.
 */
export async function restoreBasketFromOrder(client: PrismaClient, input: { customerId: string; orderId: string; commerceEnabled: boolean; now: Date }): Promise<RestoreOutcome> {
  const order = await client.order.findFirst({ where: { id: input.orderId, customerId: input.customerId }, select: { id: true, status: true, paymentStatus: true, items: { select: { quantity: true, variant: { select: { catalogueProductId: true } } } } } });
  if (!order) return { ok: false, code: "not_found" };
  if (order.paymentStatus === "paid" || order.paymentStatus === "refunded" || order.paymentStatus === "partially_refunded" || order.status === "paid" || order.status === "processing" || order.status === "fulfilled" || order.status === "completed") return { ok: false, code: "order_paid" };

  let cancelled = false;
  if (order.status === "pending") {
    const out = await cancelOrder(client, { orderId: order.id, actor: { kind: "customer", customerId: input.customerId }, reason: "returned to basket", now: input.now });
    cancelled = out.ok;
  }
  const owner = { customerId: input.customerId };
  const have = new Set((await client.cart.findFirst({ where: { customerId: input.customerId, status: "open" }, select: { items: { select: { variant: { select: { catalogueProductId: true } } } } } }))?.items.map((i) => i.variant.catalogueProductId) ?? []);
  let restored = 0;
  if (order.items.length > 0) await getOrCreateCart(client, owner, input.now); // addCartItem needs an open cart
  for (const item of order.items) {
    const id = item.variant?.catalogueProductId;
    if (!id || have.has(id)) continue;
    const r = await addCartItem(client, owner, id, item.quantity, { commerceEnabled: input.commerceEnabled, now: input.now });
    if (r.ok) restored++; // a product that can no longer be ordered is simply not carried back
  }
  return { ok: true, restored, cancelled };
}

// ---------- unpaid orders whose hold has run out ----------

export const EXPIRY_REASON = "reservation expired";

/**
 * An order nobody started paying for keeps its licence keys held only for RESERVATION_TTL_MS. Once that has passed the order is
 * cancelled ("reservation expired") and its keys return to stock, through the SAME cancellation rules as everyone else (so an order
 * with a payment in flight, however old, is never touched here). Safe to run concurrently and repeatedly: each cancellation happens
 * under the order lock and a cancelled order is skipped. At most `limit` orders per call; the next run takes the rest.
 */
export async function cancelExpiredUnpaidOrders(client: PrismaClient, now: Date, limit = 200): Promise<number> {
  const cutoff = new Date(now.getTime() - RESERVATION_TTL_MS);
  const due = await client.order.findMany({
    where: { status: "pending", paymentStatus: "unpaid", fulfilmentStatus: "unfulfilled", events: { some: { toStatus: "pending", createdAt: { lte: cutoff } } }, payments: { none: { status: { in: ["pending", "authorized", "paid"] } } } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true }, // "pending" is stamped with the application's clock when the order is placed: that, not a database default, starts the hold
  });
  let cancelled = 0;
  for (const o of due) {
    const out = await cancelOrder(client, { orderId: o.id, actor: { kind: "system" }, reason: EXPIRY_REASON, now });
    if (out.ok && !out.already) cancelled++;
  }
  return cancelled;
}
