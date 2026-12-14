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

import { createHash, randomUUID } from "node:crypto";
import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { applyProviderEvent, beginPayment, PaymentMismatchError, PaymentProviderError, type PaymentProvider, type PaymentRecord, type ProviderEvent } from "../commerce/payment";
import { orderTotalsConsistent, setPaymentStatus, transitionOrder, type Order } from "../commerce/order";
import { LATE_CAPTURE_REFUND_REASON, lateCaptureRefundAlert, type LateCaptureRefundProblem } from "../commerce/refund";
import { orderability } from "../commerce/variant";
import { log } from "../logger";
import { getOrderById, lockOrder, orderSelect, persistOrderChange, toDomainOrder } from "./orders";
import { getVariantsByIds, lookupFrom } from "./products";
import { latePaymentRefundEmail, orderConfirmationEmail, teamOrderEmail, type OrderEmailDetails } from "../mail/templates";
import { orderNotifyRecipient } from "../commerce/teamNotification";
import { invoiceLinkKey, invoiceLinkUrl } from "../commerce/invoiceLink";
import { enqueueEmail } from "./emailOutbox";
import { raiseException, resolveBySystem } from "./opsExceptions";
import { applyRefundEvent, executeRefund, findRefundByProviderRef, isRefundEvent, requestRefundInTx, SYSTEM_ACTOR } from "./refunds";
import { extendHold, lockAndCheckHold, PAYMENT_HOLD_MS } from "./reservations";
import { issueInvoiceInTx } from "./business";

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

/** The customer's own order's payment that is still open at the provider (pending or authorized, with a stored provider reference), if any. */
export async function findOpenProviderPayment(db: Db, customerId: string, orderId: string): Promise<{ id: string; provider: string; providerPaymentId: string } | null> {
  const row = await db.payment.findFirst({ where: { orderId, order: { customerId }, status: { in: ["pending", "authorized"] }, providerPaymentId: { not: null } }, orderBy: { createdAt: "desc" }, select: { id: true, provider: true, providerPaymentId: true } });
  return row?.providerPaymentId ? { id: row.id, provider: row.provider, providerPaymentId: row.providerPaymentId } : null;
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
      await tx.payment.create({ data: { id: r.payment.id, orderId: r.payment.orderId, provider: r.payment.provider, idempotencyKey: r.payment.idempotencyKey, amountCents: r.payment.amountCents, currency: r.payment.currency, status: r.payment.status, createdAt: input.now } });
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

export type ReferenceOutcome = "attached" | "already" | "conflict";

/**
 * Stores the provider's id for a payment, atomically and without ever overwriting: "attached" (it was empty), "already" (the same id was
 * stored before: a retry or a concurrent webhook binding got there first) or "conflict" (a DIFFERENT id is stored, or the id belongs to
 * another payment). Unlike attachProviderReference the caller learns which, so a failure is never silently treated as success.
 */
export async function ensureProviderReference(db: Db, paymentId: string, provider: string, providerPaymentId: string): Promise<ReferenceOutcome> {
  try {
    if ((await db.payment.updateMany({ where: { id: paymentId, provider, providerPaymentId: null }, data: { providerPaymentId } })).count === 1) return "attached";
  } catch (e) {
    if (isUniqueViolation(e)) return "conflict"; // this session id is already stored on another payment
    throw e;
  }
  const row = await db.payment.findUnique({ where: { id: paymentId }, select: { providerPaymentId: true } });
  return row?.providerPaymentId === providerPaymentId ? "already" : "conflict";
}

/** On failure, `verified` is the payment attempt as the DATABASE knows it (present whenever the claimed id exists): the only ids safe to copy into an exception. */
export type BindOutcome = { ok: true; payment: PaymentRecord } | { ok: false; reason: "not_found" | "mismatch" | "conflict"; detail: string; verified?: { paymentId: string; orderId: string } };

/**
 * A VERIFIED event named a local payment attempt (event.paymentRef) but no payment holds the event's provider reference: the reference was
 * never stored (a crash or database error after the provider created the checkout). Attach it, but only after proving the association:
 *   - the payment exists, belongs to this provider and to the order the event names (the order id alone never identifies an attempt),
 *   - the event's amount and currency equal the payment's,
 *   - the payment has no reference yet (a stored one is never replaced) and no other payment holds this one (unique index).
 * Runs under the order lock, so a concurrent duplicate event or the job that settles stale payments cannot interleave; the second caller
 * sees "already" and succeeds with the same payment. Nothing is attached on a mismatch.
 */
export async function bindProviderReference(client: PrismaClient, provider: string, event: ProviderEvent): Promise<BindOutcome> {
  const ref = event.paymentRef;
  if (!ref) return { ok: false, reason: "not_found", detail: "event carries no payment attempt" };
  const probe = await client.payment.findUnique({ where: { id: ref.paymentId }, select: { orderId: true } });
  if (!probe) return { ok: false, reason: "not_found", detail: "no such payment attempt" };
  const verified = { paymentId: ref.paymentId, orderId: probe.orderId };
  try {
    return await inTransaction(client, async (tx): Promise<BindOutcome> => {
      await lockOrder(tx, probe.orderId);
      const p = await tx.payment.findUnique({ where: { id: ref.paymentId }, select: paymentSelect });
      if (!p) return { ok: false, reason: "not_found", detail: "no such payment attempt" };
      if (p.provider !== provider) return { ok: false, reason: "mismatch", detail: "payment belongs to another provider", verified };
      if (p.orderId !== ref.orderId) return { ok: false, reason: "mismatch", detail: "payment is for a different order", verified };
      if (p.amountCents !== event.amountCents || p.currency !== event.currency) return { ok: false, reason: "mismatch", detail: "amount or currency differs from the payment", verified };
      if (p.providerPaymentId === event.providerPaymentId) return { ok: true, payment: toRecord(p) }; // bound meanwhile by an identical event
      if (p.providerPaymentId !== null) return { ok: false, reason: "conflict", detail: "payment already holds a different provider reference", verified };
      const done = await tx.payment.updateMany({ where: { id: p.id, providerPaymentId: null }, data: { providerPaymentId: event.providerPaymentId } });
      if (done.count !== 1) return { ok: false, reason: "conflict", detail: "reference changed concurrently", verified };
      log("warn", "payment.reference_recovered", { provider, paymentId: p.id, eventId: event.id });
      return { ok: true, payment: toRecord({ ...p, providerPaymentId: event.providerPaymentId }) };
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, reason: "conflict", detail: "this provider reference is held by another payment", verified };
    throw e;
  }
}

/** The provider refused to create the payment: fail the payment and the order together. */
export function failStartedPayment(client: PrismaClient, paymentId: string, code: string, now: Date, followUp?: (tx: Prisma.TransactionClient, orderId: string) => Promise<void>): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const p = await tx.payment.findUnique({ where: { id: paymentId }, select: paymentSelect });
    if (!p || p.status !== "pending") return false;
    await lockOrder(tx, p.orderId);
    const before = (await getOrderById(tx, p.orderId))!;
    const after = before.status === "payment_pending" ? transitionOrder(setPaymentStatus(before, "failed"), "failed", { id: "system" }, code, now) : setPaymentStatus(before, "failed");
    await tx.payment.update({ where: { id: paymentId }, data: { status: "failed", failureCode: code } });
    await persistOrderChange(tx, before, after);
    if (followUp) await followUp(tx, p.orderId); // in the same transaction: the follow-up (an email, an exception) exists if and only if the failure committed
    return true;
  });
}

export interface StalePayment {
  id: string;
  orderId: string;
  provider: string;
  providerPaymentId: string | null;
  status: "pending" | "authorized";
  amountCents: number;
  currency: string;
  createdAt: Date;
}

/** Payments the provider has not settled although the hold they were started under has long run out. Oldest first, bounded. */
export function findStalePayments(db: Db, createdBefore: Date, limit = 100): Promise<StalePayment[]> {
  return db.payment.findMany({
    where: { status: { in: ["pending", "authorized"] }, createdAt: { lte: createdBefore } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true, orderId: true, provider: true, providerPaymentId: true, status: true, amountCents: true, currency: true, createdAt: true },
  }) as Promise<StalePayment[]>;
}

// ---------- provider events ----------

export type EventOutcome =
  | { outcome: "applied" | "ignored" | "duplicate" | "unknown_payment" | "unknown_refund" }
  /** Money arrived for an order that had already failed or been cancelled (C4): recorded, a refund requested, an exception raised. */
  | { outcome: "late_capture"; refundId: string | null }
  | { outcome: "rejected"; reason: string };

/** Applies one VERIFIED provider event. Safe to call any number of times with the same event. */
export async function processProviderEvent(client: PrismaClient, provider: string, event: ProviderEvent, now: Date, opts: Pick<SettleOptions, "siteUrl"> = {}): Promise<EventOutcome> {
  let payment = await getPaymentByProviderRef(client, provider, event.providerPaymentId);
  if (payment && event.paymentRef && payment.id !== event.paymentRef.paymentId) {
    // The reference is stored on one payment but the signed event says it belongs to another attempt: never guess which is right.
    return reject(client, provider, event, "mismatch", "event names a different payment attempt than the one holding this reference", { paymentId: payment.id, orderId: payment.orderId });
  }
  if (!payment && event.paymentRef) {
    // The provider created the checkout but its id was never stored (crash or database error in between): prove the association, attach.
    const bound = await bindProviderReference(client, provider, event);
    if (bound.ok) {
      payment = bound.payment;
      // The stale-payment job may already have raised "no provider reference" for this attempt: the reference is back, so it closes itself.
      await resolveBySystem(client, `payment_reference_missing:${payment.id}`, "the provider reference was recovered from a verified event", now).catch(() => undefined);
    } else if (bound.reason !== "not_found") return reject(client, provider, event, bound.reason, bound.detail, bound.verified);
  }
  // Not recorded as processed (the answer is 404), so the provider's retry can succeed once the payment reference is attached.
  if (!payment) return unmatched(client, provider, event);
  // NOTE: a `payment_unmatched` exception is NOT closed here. Holding the reference is not settlement: the event can still be rejected
  // (amount, currency) or fail. It is closed below, only once this paid event has actually been applied.
  // A refund event for a refund we have no record of (yet) is not recorded as processed, so the provider's retry can succeed once the
  // refund carries the provider's reference.
  if ((event.type === "refund.succeeded" || event.type === "refund.failed") && !(event.providerRefundId && (await findRefundByProviderRef(client, payment.id, event.providerRefundId)))) {
    log("warn", "payment.event.unknown_refund", { provider, eventId: event.id, type: event.type });
    return { outcome: "unknown_refund" };
  }
  try {
    const settled = await inTransaction(client, async (tx): Promise<EventOutcome> => {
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
      // LATE CAPTURE: the provider took the money for an order that had already failed or been cancelled. The state machine rightly refuses to
      // revive such an order (and no licence is ever assigned to it), but the money is real, so it is recorded truthfully, refunded, and put in
      // front of a person. Nothing else about the order changes.
      if (event.type === "payment.paid" && (before.status === "failed" || before.status === "cancelled")) {
        await tx.payment.update({ where: { id: payment.id }, data: { status: "paid", ...transactionIdOf(event) } });
        await tx.order.update({ where: { id: before.id }, data: { paymentStatus: "paid" } });
        const refundId = await recordLateCapture(tx, { order: before, payment: current, siteUrl: opts.siteUrl ?? null, now });
        await tx.paymentWebhookEvent.update({ where: { provider_eventId: { provider, eventId: event.id } }, data: { processedAt: now } });
        return { outcome: "late_capture", refundId };
      }
      if (result.outcome === "applied") {
        await tx.payment.update({ where: { id: payment.id }, data: { status: result.payment.status, failureCode: result.payment.failureCode, providerPaymentId: result.payment.providerPaymentId, ...(result.payment.status === "paid" ? transactionIdOf(event) : {}) } });
        await persistOrderChange(tx, before, result.order);
        // The invoice is numbered in the same transaction that records the money: a paid order always has exactly one, gap-free.
        if (result.order.paymentStatus === "paid" && before.paymentStatus !== "paid") {
          await issueInvoiceInTx(tx, before.id, now);
          // MANUAL FULFILMENT, ALWAYS: confirmed money does not select, assign or deliver any key. The keys held at checkout stay held (a stock
          // hold, not a selection) for staff to review and approve, so the hold is lengthened from minutes to REVIEW_HOLD_MS (the expiry sweep
          // would otherwise hand them to another buyer while the order waits), and the customer is told the payment arrived, in the same
          // transaction that recorded it. A person then selects the key(s) and approves (licences.ts fulfilOrder).
          await holdForReview(tx, result.order, opts.siteUrl ?? null, now);
        }
      } else {
        log("info", "payment.event.ignored", { provider, eventId: event.id, type: event.type, reason: result.reason });
      }
      await tx.paymentWebhookEvent.update({ where: { provider_eventId: { provider, eventId: event.id } }, data: { processedAt: now } });
      return { outcome: result.outcome === "duplicate" ? "duplicate" : result.outcome };
    });
    // The money this paid event reported is now recorded (applied, a redelivery of an event that was, or a late capture that is being
    // refunded under its own exception): only now does "a paid session nobody held" stop being an open question. A rejected, ignored or
    // failed settlement leaves it open.
    if (event.type === "payment.paid" && (settled.outcome === "applied" || settled.outcome === "duplicate" || settled.outcome === "late_capture")) {
      await resolveBySystem(client, unmatchedKey(provider, event.providerPaymentId), "the paid event was matched to a payment and settled", now).catch(() => undefined);
    }
    return settled;
  } catch (e) {
    if (e instanceof PaymentMismatchError) {
      // The transaction rolled back: nothing mutated. Remember the delivery as rejected (processedAt stays null).
      await client.paymentWebhookEvent.createMany({ data: [{ provider, eventId: event.id }], skipDuplicates: true });
      log("warn", "payment.event.rejected", { provider, eventId: event.id, type: event.type, reason: e.message });
      if (event.type === "payment.paid") {
        // A signed "paid" that disagrees with the payment it belongs to is possible money with no settlement: put it in front of a person.
        await raiseException(client, {
          type: "payment_event_rejected",
          severity: "critical",
          summary: `A signed provider event reports this payment as PAID but was rejected (${e.message}). Nothing was changed, so the order is not paid here. Check the payment at the provider: if the customer was charged, reconcile it by hand (docs/PAYMENTS-STRIPE.md).`,
          orderId: payment.orderId,
          paymentId: payment.id,
          detail: { eventId: clip(event.id), eventAmountCents: event.amountCents, eventCurrency: event.currency, paymentAmountCents: payment.amountCents, paymentCurrency: payment.currency },
          dedupeKey: `payment_event_rejected:${provider.slice(0, 40)}:${digest(event.id)}`,
        }).catch((err: unknown) => log("error", "payment.reject_exception_failed", { error: err instanceof Error ? err.name : "unknown" }));
      }
      return { outcome: "rejected", reason: e.message };
    }
    throw e;
  }
}

/**
 * How long a PAID order's keys stay held while it waits for staff review (manual fulfilment). Long enough for a weekend and a holiday; short
 * enough that an order nobody ever looks at cannot lock stock forever. When it runs out the keys return to stock, and approving the order
 * later reserves keys afresh (or fails visibly, with an exception, if there is no stock).
 */
export const REVIEW_HOLD_MS = 30 * 24 * 3_600_000;

async function holdForReview(tx: Prisma.TransactionClient, order: Order, siteUrl: string | null, now: Date): Promise<void> {
  const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: { in: order.items.map((i) => i.id) }, status: "reserved" }, select: { id: true } });
  if (held.length) await extendHold(tx, held.map((k) => k.id), new Date(now.getTime() + REVIEW_HOLD_MS));
  const [customer, stored, payment, invoice] = await Promise.all([
    tx.customer.findUnique({ where: { id: order.customerId }, select: { email: true, name: true } }),
    tx.order.findUnique({ where: { id: order.id }, select: { customerNote: true, customerPhone: true, billingAddress: true } }),
    tx.payment.findFirst({ where: { orderId: order.id, status: "paid" }, orderBy: { createdAt: "desc" }, select: { provider: true, providerTransactionId: true, providerPaymentId: true } }),
    tx.invoice.findUnique({ where: { orderId: order.id }, select: { number: true } }),
  ]);
  if (!customer) return;
  const details: OrderEmailDetails = {
    orderId: order.id, orderNumber: order.orderNumber, totalCents: order.totalCents, currency: order.currency, placedAt: order.placedAt ?? now,
    customerName: customer.name, customerEmail: customer.email,
    lines: order.items.map((l) => ({ name: l.productName, variantLabel: l.variantLabel, quantity: l.quantity, unitPriceCents: l.unitPriceCents, netCents: l.totalCents - l.taxCents })),
    subtotalCents: order.subtotalCents, discountCents: order.discountCents, taxCents: order.taxCents,
    paymentStatus: "paid", paymentProvider: payment?.provider ?? null, paymentReference: payment?.providerTransactionId ?? payment?.providerPaymentId ?? null,
    invoiceNumber: invoice?.number ?? null, customerNote: stored?.customerNote ?? null,
    customerPhone: stored?.customerPhone ?? null,
    billing: (stored?.billingAddress as unknown as OrderEmailDetails["billing"]) ?? null,
    invoiceUrl: invoiceLinkUrl(siteUrl, order.id, now, invoiceLinkKey()),
  };
  // CUSTOMER confirmation (order details, payment information, invoice pointer). Never a licence key.
  const mail = orderConfirmationEmail(details, siteUrl);
  await enqueueEmail(tx, { template: "payment_received", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `payment-received:${order.id}`, orderId: order.id }, now);
  // TEAM notification, a separate message to the team mailbox. Queued in the SAME transaction that recorded the payment as paid, so it exists
  // if and only if the order really became paid, and its dedupe key makes a webhook retry, a capture and the reconciliation job all produce ONE.
  const team = teamOrderEmail(details, siteUrl);
  await enqueueEmail(tx, { template: "team_new_order", to: orderNotifyRecipient(), subject: team.subject, text: team.text, html: team.html, dedupeKey: `team-order:${order.id}`, orderId: order.id }, now);
}

/** The provider's transaction id (Stripe payment intent, PayPal capture) to store with a paid payment, when the event carries a plausible one. */
const transactionIdOf = (event: ProviderEvent): { providerTransactionId?: string } =>
  typeof event.transactionId === "string" && /^[A-Za-z0-9_-]{3,100}$/.test(event.transactionId) ? { providerTransactionId: event.transactionId } : {};

const digest = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 40);
/** Provider-supplied text is data, never trusted: bounded before it goes into an exception's detail. */
const clip = (v: unknown, n = 120): string | null => (typeof v === "string" ? v.slice(0, n) : null);
const unmatchedKey = (provider: string, providerPaymentId: string) => `payment_unmatched:${provider.slice(0, 40)}:${digest(providerPaymentId)}`;

/**
 * A verified event for a payment nobody holds: no stored reference, and the event names no known attempt (an attempt id that does not exist,
 * or none at all, as on checkouts created before the metadata change). The answer stays "unknown_payment" (404) so the provider's retry can
 * succeed once the reference is stored. A PAID event is money, so it is also put in front of a person: ONE exception per provider session
 * however often it is redelivered, closed automatically when a payment holds the reference later. Other event kinds (pending, failed) are
 * only logged. Ids copied from the event go in `detail` only (clipped), never in the exception's order/payment columns: nothing in an
 * event is trusted as a pointer to our own rows.
 */
async function unmatched(db: Db, provider: string, event: ProviderEvent): Promise<EventOutcome> {
  log("warn", "payment.event.unknown_payment", { provider, eventId: event.id, type: event.type, namesAttempt: event.paymentRef !== undefined });
  if (event.type === "payment.paid") {
    await raiseException(db, {
      type: "payment_unmatched",
      severity: "critical",
      summary: "A signed provider event reports a PAID checkout, but no Tresbizz payment holds that provider reference and the event does not name a known payment attempt. Money may have been taken for nothing. The provider keeps retrying; if the reference is stored later this closes by itself, otherwise reconcile it by hand (docs/PAYMENTS-STRIPE.md, \"A payment with no provider reference\").",
      detail: { provider: clip(provider, 40), providerPaymentId: clip(event.providerPaymentId), eventId: clip(event.id), amountCents: event.amountCents, currency: event.currency, event: event.paymentRef ? "names an attempt that does not exist" : "names no payment attempt", claimedPaymentId: clip(event.paymentRef?.paymentId), claimedOrderId: clip(event.paymentRef?.orderId) },
      dedupeKey: unmatchedKey(provider, event.providerPaymentId),
    }).catch((e: unknown) => log("error", "payment.unmatched_exception_failed", { error: e instanceof Error ? e.name : "unknown" }));
  }
  return { outcome: "unknown_payment" };
}

/**
 * A signed event whose payment attempt contradicts what we hold (wrong order, amount or currency, a different stored reference, or a
 * reference held by another attempt): change nothing, put it in front of a person (one exception per event), answer "rejected".
 * `verified` is the attempt as the database knows it; the event's own claims appear only in `detail`.
 */
async function reject(db: Db, provider: string, event: ProviderEvent, code: string, detail: string, verified?: { paymentId: string; orderId: string }): Promise<EventOutcome> {
  log("error", "payment.event.reference_rejected", { eventId: event.id, type: event.type, code });
  await raiseException(db, {
    type: "payment_reference_unmatched",
    severity: "critical",
    summary: `A signed provider event could not be matched to a payment (${detail}). Nothing was changed. Money may have been taken: check the payment at the provider.`,
    paymentId: verified?.paymentId ?? null,
    orderId: verified?.orderId ?? null,
    detail: { code, eventType: event.type, eventId: clip(event.id), providerPaymentId: clip(event.providerPaymentId), amountCents: event.amountCents, currency: event.currency, claimedPaymentId: clip(event.paymentRef?.paymentId), claimedOrderId: clip(event.paymentRef?.orderId) },
    dedupeKey: `payment_reference_unmatched:${provider.slice(0, 40)}:${digest(event.id)}`,
  }).catch((e: unknown) => log("error", "payment.reference_exception_failed", { error: e instanceof Error ? e.name : "unknown" }));
  return { outcome: "rejected", reason: detail };
}

/** What the caller can supply beyond the event: the provider (to execute a late-capture refund) and the site address (for email links). */
export interface SettleOptions {
  provider?: PaymentProvider;
  siteUrl?: string | null;
}

/** Inside the event's transaction: ask for the full refund, raise the exception, email the customer. Returns the refund's id (null if it could not be requested). */
async function recordLateCapture(tx: Prisma.TransactionClient, i: { order: Order; payment: PaymentRecord; siteUrl: string | null; now: Date }): Promise<string | null> {
  const { order, payment, now } = i;
  const requested = await requestRefundInTx(tx, { paymentId: payment.id, amountCents: payment.amountCents, reason: `${LATE_CAPTURE_REFUND_REASON}: the payment arrived after the order was ${order.status}`, orderItemId: null, clientKey: `late-capture-${payment.id}`, actor: SYSTEM_ACTOR, revealedPolicy: "deny", revealedAcknowledged: false, now });
  const refundId = requested.ok ? requested.refund.id : null;
  await raiseException(tx, {
    type: "late_capture",
    severity: "critical",
    summary: `Money was captured for order ${order.orderNumber}, which had already ${order.status === "failed" ? "failed" : "been cancelled"}. ${refundId ? "A full refund has been REQUESTED, not completed: it is done only when the provider confirms it (this exception then closes by itself). If the provider refuses it or its outcome is unknown, a separate critical exception is raised." : "No refund could be requested automatically: refund it by hand at the provider."}`,
    orderId: order.id,
    paymentId: payment.id,
    detail: { orderStatus: order.status, amountCents: payment.amountCents, currency: payment.currency, refundId, refundRefused: requested.ok ? null : requested.code },
    dedupeKey: `late_capture:${payment.id}`,
  });
  const customer = await tx.customer.findUnique({ where: { id: order.customerId }, select: { email: true } });
  if (customer) {
    const mail = latePaymentRefundEmail({ orderNumber: order.orderNumber, totalCents: payment.amountCents, currency: payment.currency }, i.siteUrl);
    await enqueueEmail(tx, { template: "late_payment_refund", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `late-capture:${payment.id}`, orderId: order.id }, now);
  }
  return refundId;
}

/** `fulfilment: "awaiting_review"` is the only value: a settled payment is paid and waits for staff; this code path never delivers a key. */
export type SettledOutcome = EventOutcome & { fulfilment?: "awaiting_review" };

/**
 * Applies one VERIFIED provider event through processProviderEvent (nothing is bypassed). It RECORDS a payment and never delivers a licence:
 * a confirmed payment leaves the order `paid`, fulfilment `unfulfilled`, its checkout key hold extended and the customer told "payment
 * received". No key is selected or assigned here, by a webhook, a capture, the stale-payment job or reconciliation; a staff member does that
 * explicitly (fulfilOrder, via POST /api/fulfilment). A late capture is still refunded straight away when we hold the provider.
 */
export async function settleProviderEvent(client: PrismaClient, provider: string, event: ProviderEvent, now: Date, opts: SettleOptions = {}): Promise<SettledOutcome> {
  const outcome = await processProviderEvent(client, provider, event, now, { siteUrl: opts.siteUrl });
  // A late capture is refunded straight away when we hold the provider; the refund is "processing" until the provider confirms it.
  if (outcome.outcome === "late_capture" && outcome.refundId && opts.provider) {
    // "processing" = the provider accepted the request; only its confirmation completes it. Anything else leaves the money unreturned: tell a person.
    let problem: { kind: LateCaptureRefundProblem; code: string } | null = null;
    try {
      const done = await executeRefund(client, outcome.refundId, opts.provider, SYSTEM_ACTOR, now);
      if (!done.ok) problem = { kind: "not_sent", code: done.code };
      else if (done.refund.status === "failed") {
        const ps = done.refund.providerStatus;
        problem = { kind: ps === "unknown" ? "unknown_outcome" : ps === "rejected" ? "rejected" : "not_sent", code: done.refund.failureCode ?? "failed" };
      }
    } catch (e) {
      log("error", "refund.late_capture.execute_failed", { refundId: outcome.refundId, error: e instanceof Error ? e.name : "unknown" });
      problem = { kind: "unknown_outcome", code: "error" }; // it may have reached the provider before the error: assume the worst
    }
    if (problem) {
      const p = await getPaymentByProviderRef(client, provider, event.providerPaymentId);
      await raiseException(client, {
        type: "late_capture_refund_failed",
        severity: "critical",
        summary: lateCaptureRefundAlert(problem.kind, problem.code),
        orderId: p?.orderId ?? null,
        paymentId: p?.id ?? null,
        detail: { refundId: outcome.refundId, problem: problem.kind, code: problem.code },
        dedupeKey: `late_capture_refund_failed:${outcome.refundId}`,
      }).catch(() => undefined);
    }
  }
  if (event.type === "payment.paid" && (outcome.outcome === "applied" || outcome.outcome === "duplicate")) return { ...outcome, fulfilment: "awaiting_review" };
  return outcome;
}

// ---------- server-side capture (providers where the buyer only approves: PayPal) ----------

/**
 * Capture is refused unless the order's keys stay held at least this much longer: the provider call takes a moment, and a capture must never
 * land after the keys went back to stock. (If it still does, the late-capture path refunds it; that is the backstop, not the plan.)
 */
export const CAPTURE_HOLD_MARGIN_MS = 2 * 60_000;

export type CaptureRefusal =
  /** No such payment for this customer, or it has no provider reference yet. */
  | "not_found"
  /** The provider takes the money itself (Stripe); there is nothing for this server to capture. */
  | "not_supported"
  /** Already paid: nothing to do (a second click, the webhook got there first). Not an error for the caller. */
  | "already_paid"
  /** The payment or order is closed (failed, cancelled, expired): it will never be captured. Nothing was charged. */
  | "not_capturable"
  /** The keys are no longer held (or would not be for long enough): capturing now could sell keys that are gone. Nothing was charged. */
  | "hold_expired"
  /** The provider refused the buyer's funding source; they can choose another at the provider and approve again. Nothing was charged. */
  | "declined"
  /** The provider refused or could not be reached. When the outcome is unknown the webhook / stale-payment job settles it. */
  | "provider_error";

export type CaptureOutcome = { ok: true; outcome: SettledOutcome } | { ok: false; code: CaptureRefusal; reason?: string };

/**
 * The payment-capture invariant, checked under the order lock immediately before asking the provider to take the money: the payment is the
 * open attempt (pending), the order is awaiting payment, and every line still holds its reserved keys until at least now + margin. A refusal
 * means the provider is never asked, so no money can move for an order whose keys may be gone.
 */
async function checkCapturable(client: PrismaClient, paymentId: string, now: Date): Promise<{ ok: true } | { ok: false; code: "not_found" | "already_paid" | "not_capturable" | "hold_expired"; reason: string }> {
  const probe = await client.payment.findUnique({ where: { id: paymentId }, select: { orderId: true } });
  if (!probe) return { ok: false, code: "not_found", reason: "no such payment" };
  return inTransaction(client, async (tx) => {
    await lockOrder(tx, probe.orderId);
    const p = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: paymentSelect });
    if (p.status === "paid" || p.status === "partially_refunded" || p.status === "refunded") return { ok: false as const, code: "already_paid" as const, reason: `payment is ${p.status}` };
    if (p.status !== "pending" || !p.providerPaymentId) return { ok: false as const, code: "not_capturable" as const, reason: `payment is ${p.status}` };
    const order = (await getOrderById(tx, p.orderId))!;
    if (order.status !== "payment_pending" || order.paymentStatus !== "pending") return { ok: false as const, code: "not_capturable" as const, reason: `order is ${order.status}` };
    const hold = await lockAndCheckHold(tx, order.items.map((i) => ({ id: i.id, variantId: i.variantId, quantity: i.quantity })), new Date(now.getTime() + CAPTURE_HOLD_MARGIN_MS));
    if (!hold.ok) return { ok: false as const, code: "hold_expired" as const, reason: hold.reason };
    return { ok: true as const };
  });
}

/**
 * Takes the money for an APPROVED checkout (PayPal) and applies the provider's answer exactly as a webhook would (same event ledger, same
 * state machine, same fulfilment), so the browser's onApprove, the redirect return page, a CHECKOUT.ORDER.APPROVED webhook and a retry can
 * all call it: the capture is idempotent at the provider (key = the payment id) and the resulting event id is deterministic, so at most one
 * capture is ever taken and it is applied once. The browser's word is never used: the outcome is what the PROVIDER answered this server.
 */
export async function captureApprovedPayment(client: PrismaClient, provider: PaymentProvider, payment: { id: string; provider: string; providerPaymentId: string | null }, now: Date, opts: SettleOptions = {}): Promise<CaptureOutcome> {
  if (!provider.capturePayment || payment.provider !== provider.key) return { ok: false, code: "not_supported" };
  if (!payment.providerPaymentId) return { ok: false, code: "not_found", reason: "no provider reference" };
  const check = await checkCapturable(client, payment.id, now);
  if (!check.ok) {
    if (check.code !== "already_paid") log("info", "payment.capture.refused", { paymentId: payment.id, code: check.code, reason: check.reason });
    return { ok: false, code: check.code, reason: check.reason };
  }
  let event: ProviderEvent;
  try {
    event = await provider.capturePayment({ providerPaymentId: payment.providerPaymentId, idempotencyKey: payment.id });
  } catch (e) {
    const reason = e instanceof PaymentProviderError ? e.reason : "error";
    log("warn", "payment.capture.provider_error", { paymentId: payment.id, provider: provider.key, outcome: e instanceof PaymentProviderError ? e.outcome : "unknown", reason });
    if (e instanceof PaymentProviderError && e.outcome === "not_done" && /INSTRUMENT_DECLINED|PAYER_ACTION_REQUIRED|PAYER_CANNOT_PAY|TRANSACTION_REFUSED/.test(reason)) return { ok: false, code: "declined", reason };
    return { ok: false, code: "provider_error", reason };
  }
  // The capture's event must be about THIS payment's provider reference; anything else is refused by the ledger's own checks.
  const outcome = await settleProviderEvent(client, provider.key, event, now, { provider, siteUrl: opts.siteUrl });
  log("info", "payment.capture.result", { paymentId: payment.id, provider: provider.key, type: event.type, outcome: outcome.outcome });
  return { ok: true, outcome };
}

/** The customer's own payment for an order (most recent attempt), for the capture endpoint: never chosen by an id the browser supplies for the provider. */
export async function findCustomerPaymentForCapture(db: Db, customerId: string, orderId: string): Promise<{ id: string; provider: string; providerPaymentId: string | null; status: string } | null> {
  return db.payment.findFirst({ where: { orderId, order: { customerId } }, orderBy: { createdAt: "desc" }, select: { id: true, provider: true, providerPaymentId: true, status: true } });
}
