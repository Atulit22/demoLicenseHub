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
import { appendAudit, type AuditActor } from "./adminAudit";
import { lockOrder, orderSelect, persistOrderChange, toDomainOrder } from "./orders";

export type CancelActor = { kind: "customer"; customerId: string } | { kind: "admin"; audit: AuditActor };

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

    const who = actor.kind === "customer" ? `customer:${actor.customerId}` : `admin:${actor.audit.adminId}`;
    const reason = input.reason?.trim() || (actor.kind === "customer" ? "cancelled by customer" : "cancelled by administrator");
    const after = transitionOrder(before, "cancelled", { id: who }, reason, input.now);
    await persistOrderChange(tx, before, after); // releases the reserved keys and writes the status event
    if (actor.kind === "admin") {
      await appendAudit(tx, actor.audit, { action: "order.cancel", entityType: "Order", entityId: before.id, metadata: { orderNumber: before.orderNumber, from: before.status, to: "cancelled", reason } });
    }
    return { ok: true, order: after, already: false };
  });
}
