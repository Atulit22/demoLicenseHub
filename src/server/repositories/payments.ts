// Payment persistence, provider-neutral. Nothing here talks to a payment provider or stores card data: it
// records a payment attempt, the provider's reference for it, and the provider events that move it along.
//
// Each state change writes the payment, the order's payment/status, the order status event and (for
// webhooks) the processed-event marker in ONE transaction, under a lock on the order, so two events for the
// same order are applied one after the other and never half-applied.
//
// Idempotency
//   - starting a payment: the stored key is "<orderId>:<client key>", so a repeated request returns the same
//     payment, and one customer's key can never collide with (or reveal) another's.
//   - webhooks: (provider, event id) is unique. The first delivery is processed; any repeat is ignored. A
//     delivery rejected for a mismatch is remembered as rejected, so a replay of it is rejected again.

import { randomUUID } from "node:crypto";
import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { applyProviderEvent, beginPayment, PaymentMismatchError, type PaymentRecord, type ProviderEvent } from "../commerce/payment";
import { setPaymentStatus, transitionOrder, type Order } from "../commerce/order";
import { log } from "../logger";
import { fulfilOrder } from "./licences";
import { getOrderById, lockOrder, orderSelect, persistOrderChange, toDomainOrder } from "./orders";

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

export type StartPaymentOutcome = { ok: true; payment: PaymentRecord; order: Order; created: boolean } | { ok: false; code: "order_not_found" | "payment_conflict"; message?: string };

/**
 * Starts (or repeats) a payment for the customer's own order. The amount is the order's stored total; no
 * amount can be passed. Moves the order to payment_pending and records the event, atomically.
 */
export function startPayment(client: PrismaClient, input: { customerId: string; orderId: string; idempotencyKey: string; provider: string; now: Date }): Promise<StartPaymentOutcome> {
  return inTransaction(client, async (tx) => {
    await lockOrder(tx, input.orderId);
    const order = await tx.order.findFirst({ where: { id: input.orderId, customerId: input.customerId }, select: { id: true } });
    if (!order) return { ok: false, code: "order_not_found" } as const;
    const before = (await getOrderById(tx, input.orderId))!;
    const existing = (await tx.payment.findMany({ where: { orderId: input.orderId }, select: paymentSelect })).map(toRecord);
    try {
      const r = beginPayment({ order: before, existing, idempotencyKey: storedKey(input.orderId, input.idempotencyKey), paymentId: randomUUID(), provider: input.provider, now: input.now });
      if (!r.created) return { ok: true, payment: r.payment, order: r.order, created: false } as const;
      await tx.payment.create({ data: { id: r.payment.id, orderId: r.payment.orderId, provider: r.payment.provider, idempotencyKey: r.payment.idempotencyKey, amountCents: r.payment.amountCents, currency: r.payment.currency, status: r.payment.status } });
      await persistOrderChange(tx, before, r.order);
      return { ok: true, payment: r.payment, order: r.order, created: true } as const;
    } catch (e) {
      if (e instanceof PaymentMismatchError) return { ok: false, code: "payment_conflict", message: e.message } as const;
      throw e;
    }
  });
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
  | { outcome: "applied" | "ignored" | "duplicate" | "unknown_payment" }
  | { outcome: "rejected"; reason: string };

/** Applies one VERIFIED provider event. Safe to call any number of times with the same event. */
export async function processProviderEvent(client: PrismaClient, provider: string, event: ProviderEvent, now: Date): Promise<EventOutcome> {
  const payment = await getPaymentByProviderRef(client, provider, event.providerPaymentId);
  if (!payment) {
    // Not recorded as processed, so the provider's retry can succeed once the payment reference is attached.
    log("warn", "payment.event.unknown_payment", { provider, eventId: event.id, type: event.type });
    return { outcome: "unknown_payment" };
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
