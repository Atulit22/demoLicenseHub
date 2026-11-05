// Payment persistence, provider-neutral. Nothing here talks to a payment provider or stores card data: it
// records a payment attempt, the provider's reference for it, and the provider events that move it along.
//
// Each state change writes the payment, the order's payment/status, the order status event and (for
// webhooks) the processed-event marker in ONE transaction, under a lock on the order, so two events for the
// same order are applied one after the other and never half-applied.
//
// Starting a payment also re-checks the order's reserved licence keys and extends their hold, in that same transaction
// (startPayment / checkPayable); a refused start writes nothing. See docs/COMMERCE-SLICE.md, "Payment start".
//
// Idempotency
//   - starting a payment: the stored key is "<orderId>:<client key>", so a repeated request returns the same
//     payment, and one customer's key can never collide with (or reveal) another's.
//   - webhooks: (provider, event id) is unique. The first delivery is processed; any repeat is ignored. A
//     delivery rejected for a mismatch is remembered as rejected, so a replay of it is rejected again.

import { randomUUID } from "node:crypto";
import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { applyProviderEvent, beginPayment, PaymentMismatchError, type PaymentRecord, type ProviderEvent } from "../commerce/payment";
import { orderTotalsConsistent, setPaymentStatus, transitionOrder, type Order } from "../commerce/order";
import { orderability } from "../commerce/variant";
import { log } from "../logger";
import { fulfilOrder } from "./licences";
import { getOrderById, lockOrder, orderSelect, persistOrderChange, toDomainOrder } from "./orders";
import { getVariantsByIds, lookupFrom } from "./products";
import { applyRefundEvent, findRefundByProviderRef, isRefundEvent } from "./refunds";
import { extendHold, lockAndCheckHold, PAYMENT_HOLD_MS } from "./reservations";

const paymentSelect = { id: true, orderId: true, provider: true, providerPaymentId: true, idempotencyKey: true, amountCents: true, currency: true, status: true, failureCode: true } as const;
type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>;
const toRecord = (r: PaymentRow): PaymentRecord => ({ ...r });

const storedKey = (orderId: string, clientKey: string) => `${orderId}:${clientKey}`;

export async function getPaymentForCustomer(db: Db, customerId: string, paymentId: string): Promise<PaymentRecord | null> {
  const row = await db.payment.findFirst({ where: { id: paymentId, order: { customerId } }, select: paymentSelect });
  return row ? toRecord(row) : null;
}

export async function getPaymentByProviderRef(db: Db, provider: string, providerPaymentId: string): Promise<PaymentRecord | null> {
  const row = await db.payment.findUnique({ where: { provider_providerPaymentId: { provider, providerPaymentId } }, select: paymentSelect });
  return row ? toRecord(row) : null;
}

export type StartPaymentFailure = "order_not_found" | "payment_conflict" | "order_not_payable" | "item_unavailable" | "order_totals_mismatch" | "reservation_unavailable";
export type StartPaymentOutcome = { ok: true; payment: PaymentRecord; order: Order; created: boolean } | { ok: false; code: StartPaymentFailure; message?: string; reason?: string };

/**
 * Starts (or repeats) a payment for the customer's own order. The amount is the order's stored total; no amount can be passed.
 *
 * Under the order lock, and before any payment exists, the order is re-checked against the database (see checkPayable):
 * it is still unpaid and open, its stored amounts agree with each other, its products are still sellable, and every line still
 * holds exactly its quantity of live reserved keys for its own product. Only then are, in ONE transaction: the payment created,
 * the order moved to payment_pending with its event, and the keys' hold lengthened to now + holdMs. Any refusal writes nothing.
 *
 * A repeat of an earlier request (same idempotency key) returns that payment untouched: it is not re-checked and extends nothing,
 * so retrying cannot stretch a hold. Only creating a payment extends, and an order can have one open payment, so a hold is
 * extended once at most.
 */
export function startPayment(client: PrismaClient, input: { customerId: string; orderId: string; idempotencyKey: string; provider: string; now: Date; holdMs?: number }): Promise<StartPaymentOutcome> {
  return inTransaction(client, async (tx): Promise<StartPaymentOutcome> => {
    await lockOrder(tx, input.orderId);
    const order = await tx.order.findFirst({ where: { id: input.orderId, customerId: input.customerId }, select: { id: true } });
    if (!order) return { ok: false, code: "order_not_found" };
    const before = (await getOrderById(tx, input.orderId))!;
    const existing = (await tx.payment.findMany({ where: { orderId: input.orderId }, select: paymentSelect })).map(toRecord);
    const key = storedKey(input.orderId, input.idempotencyKey);
    // A repeat, or an order that already has an open or settled payment, is decided by beginPayment exactly as before.
    const decidedByHistory = existing.some((p) => p.idempotencyKey === key || p.status === "pending" || p.status === "authorized" || p.status === "paid");
    let held: string[] = [];
    if (!decidedByHistory) {
      const check = await checkPayable(tx, before, input.now);
      if (!check.ok) {
        log("warn", "payment.start.refused", { orderId: before.id, code: check.code, reason: check.reason });
        return check;
      }
      held = check.keyIds;
    }
    try {
      const r = beginPayment({ order: before, existing, idempotencyKey: key, paymentId: randomUUID(), provider: input.provider, now: input.now });
      if (!r.created) return { ok: true, payment: r.payment, order: r.order, created: false };
      await tx.payment.create({ data: { id: r.payment.id, orderId: r.payment.orderId, provider: r.payment.provider, idempotencyKey: r.payment.idempotencyKey, amountCents: r.payment.amountCents, currency: r.payment.currency, status: r.payment.status } });
      await persistOrderChange(tx, before, r.order);
      await extendHold(tx, held, new Date(input.now.getTime() + (input.holdMs ?? PAYMENT_HOLD_MS)));
      return { ok: true, payment: r.payment, order: r.order, created: true };
    } catch (e) {
      if (e instanceof PaymentMismatchError) return { ok: false, code: "payment_conflict", message: e.message };
      throw e;
    }
  });
}

/**
 * The payment-start invariant, evaluated inside the transaction that holds the order lock. On success the keys' rows are locked
 * (FOR UPDATE) until that transaction ends, so what was checked cannot change before the payment is recorded.
 */
async function checkPayable(tx: Prisma.TransactionClient, order: Order, now: Date): Promise<{ ok: true; keyIds: string[] } | { ok: false; code: StartPaymentFailure; reason: string }> {
  const no = (code: StartPaymentFailure, reason: string) => ({ ok: false, code, reason }) as const;
  if (order.status !== "pending" || order.paymentStatus !== "unpaid" || order.fulfilmentStatus !== "unfulfilled") return no("order_not_payable", `order is ${order.status}`);
  if (!orderTotalsConsistent(order)) return no("order_totals_mismatch", "stored amounts disagree");
  if (order.items.some((i) => !i.variantId)) return no("item_unavailable", "an item no longer links to a product");
  // Still sellable (active, commercial, resale authorised, priced). Stock is NOT asked of the catalogue here: the order's own keys are
  // reserved, so the catalogue rightly shows them as taken. Whether the order still holds them is the hold check below.
  const variants = lookupFrom(await getVariantsByIds(tx, order.items.map((i) => i.variantId), order.currency, now));
  for (const i of order.items) {
    const v = variants(i.variantId);
    if (!v) return no("item_unavailable", "product no longer exists");
    const o = orderability({ ...v, availability: "in_stock", stockQuantity: null }, true); // payments are only reachable when commerce is enabled
    if (!o.orderable) return no("item_unavailable", o.reason);
  }
  const hold = await lockAndCheckHold(tx, order.items.map((i) => ({ id: i.id, variantId: i.variantId, quantity: i.quantity })), now);
  if (!hold.ok) return no("reservation_unavailable", hold.reason);
  return { ok: true, keyIds: hold.keyIds };
}

/** Records the provider's own id for a payment the provider has accepted. Only fills an empty reference. */
export async function attachProviderReference(db: Db, paymentId: string, providerPaymentId: string): Promise<boolean> {
  try {
    return (await db.payment.updateMany({ where: { id: paymentId, providerPaymentId: null }, data: { providerPaymentId } })).count === 1;
  } catch (e) {
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

/** The provider refused to create the payment: fail the payment and the order together. */
export function failStartedPayment(client: PrismaClient, paymentId: string, code: string, now: Date): Promise<void> {
  return inTransaction(client, async (tx) => {
    const p = await tx.payment.findUnique({ where: { id: paymentId }, select: paymentSelect });
    if (!p || p.status !== "pending") return;
    await lockOrder(tx, p.orderId);
    const before = (await getOrderById(tx, p.orderId))!;
    const after = before.status === "payment_pending" ? transitionOrder(setPaymentStatus(before, "failed"), "failed", { id: "system" }, code, now) : setPaymentStatus(before, "failed");
    await tx.payment.update({ where: { id: paymentId }, data: { status: "failed", failureCode: code } });
    await persistOrderChange(tx, before, after);
  });
}

// ---------- provider events ----------

export type EventOutcome =
  | { outcome: "applied" | "ignored" | "duplicate" | "unknown_payment" | "unknown_refund" }
  | { outcome: "rejected"; reason: string };

/** Applies one VERIFIED provider event. Safe to call any number of times with the same event. */
export async function processProviderEvent(client: PrismaClient, provider: string, event: ProviderEvent, now: Date): Promise<EventOutcome> {
  const payment = await getPaymentByProviderRef(client, provider, event.providerPaymentId);
  if (!payment) {
    // Not recorded as processed, so the provider's retry can succeed once the payment reference is attached.
    log("warn", "payment.event.unknown_payment", { provider, eventId: event.id, type: event.type });
    return { outcome: "unknown_payment" };
  }
  // A refund event for a refund we have no record of (yet) is not recorded as processed, so the provider's retry can succeed once the
  // refund carries the provider's reference.
  if ((event.type === "refund.succeeded" || event.type === "refund.failed") && !(event.providerRefundId && (await findRefundByProviderRef(client, payment.id, event.providerRefundId)))) {
    log("warn", "payment.event.unknown_refund", { provider, eventId: event.id, type: event.type });
    return { outcome: "unknown_refund" };
  }
  try {
    return await inTransaction(client, async (tx): Promise<EventOutcome> => {
      await lockOrder(tx, payment.orderId);
      const inserted = await tx.paymentWebhookEvent.createMany({ data: [{ provider, eventId: event.id }], skipDuplicates: true });
      if (inserted.count === 0) {
        const seen = await tx.paymentWebhookEvent.findUnique({ where: { provider_eventId: { provider, eventId: event.id } }, select: { processedAt: true } });
        return seen?.processedAt ? { outcome: "duplicate" } : { outcome: "rejected", reason: "this event was rejected earlier" };
      }
      const orderRow = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId }, select: orderSelect });
      const before = toDomainOrder(orderRow);
      const current = toRecord(await tx.payment.findUniqueOrThrow({ where: { id: payment.id }, select: paymentSelect }));
      if (isRefundEvent(event)) {
        // Refunds go through the ledger (refunds.ts): it owns the payment/order refund states and the licence effects.
        const applied = await applyRefundEvent(tx, provider, payment.id, event, now);
        if (applied === "ignored") log("info", "payment.event.ignored", { provider, eventId: event.id, type: event.type, reason: "no change to the refund ledger" });
        await tx.paymentWebhookEvent.update({ where: { provider_eventId: { provider, eventId: event.id } }, data: { processedAt: now } });
        return { outcome: applied };
      }
      const result = applyProviderEvent({ order: before, payment: current, event, processedEventIds: new Set(), now });
      if (result.outcome === "applied") {
        await tx.payment.update({ where: { id: payment.id }, data: { status: result.payment.status, failureCode: result.payment.failureCode, providerPaymentId: result.payment.providerPaymentId } });
        await persistOrderChange(tx, before, result.order);
      } else {
        log("info", "payment.event.ignored", { provider, eventId: event.id, type: event.type, reason: result.reason });
      }
      await tx.paymentWebhookEvent.update({ where: { provider_eventId: { provider, eventId: event.id } }, data: { processedAt: now } });
      return { outcome: result.outcome === "duplicate" ? "duplicate" : result.outcome };
    });
  } catch (e) {
    if (e instanceof PaymentMismatchError) {
      // The transaction rolled back: nothing mutated. Remember the delivery as rejected (processedAt stays null).
      await client.paymentWebhookEvent.createMany({ data: [{ provider, eventId: event.id }], skipDuplicates: true });
      log("warn", "payment.event.rejected", { provider, eventId: event.id, type: event.type, reason: e.message });
      return { outcome: "rejected", reason: e.message };
    }
    throw e;
  }
}

export type SettledOutcome = EventOutcome & { fulfilment?: "fulfilled" | "already" | "failed" | "not_ready" };

/**
 * Applies one VERIFIED provider event through processProviderEvent (nothing is bypassed), and when that event is a
 * successful payment, fulfils the order straight away: the reserved keys are assigned and the order becomes
 * fulfilled, with no administrator step. It also runs for a duplicate delivery of the paid event, so a crash between
 * "payment recorded" and "keys assigned" is healed by the provider's retry. Fulfilment is idempotent and cannot
 * assign a key twice. A shortage leaves the order paid with fulfilment "failed" for an administrator to retry.
 */
export async function processEventAndFulfil(client: PrismaClient, provider: string, event: ProviderEvent, now: Date): Promise<SettledOutcome> {
  const outcome = await processProviderEvent(client, provider, event, now);
  if (event.type !== "payment.paid" || (outcome.outcome !== "applied" && outcome.outcome !== "duplicate")) return outcome;
  const payment = await getPaymentByProviderRef(client, provider, event.providerPaymentId);
  if (!payment) return outcome;
  const done = await fulfilOrder(client, payment.orderId, { id: "system" }, now);
  return { ...outcome, fulfilment: done.ok ? (done.already ? "already" : "fulfilled") : done.code === "order_not_ready" ? "not_ready" : "failed" };
}
