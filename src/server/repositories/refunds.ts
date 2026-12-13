// Refund persistence: the ledger of money going back to customers, and every rule that protects it.
//
//   request   an administrator asks to refund (part of) a payment. Under the ORDER ROW LOCK: the payment must be settled, the amount
//             must be a positive whole number of cents no greater than what is still refundable (payment - every requested,
//             processing or succeeded refund), the licences the refund covers are inspected (a key the customer has already been shown
//             is governed by the revealed-key policy), and the refund row is written with its audit record. Two concurrent requests
//             serialise on the lock, so their total can never exceed the payment.
//   execute   hands a requested (or failed) refund to the payment provider, OUTSIDE any transaction, with the refund's own id as the
//             provider idempotency key (so a retry after a timeout cannot refund twice). The provider accepting it makes it
//             "processing". It becomes "succeeded" only when the provider says so (a verified webhook, or a synchronous confirmation),
//             and only then do the payment, the order and the licences change. No provider configured => the refund is recorded as
//             failed ("provider_not_configured"): Tresbizz never pretends money moved.
//   events    a verified provider event completes or fails a refund. Replays are ignored (the (provider, event id) ledger plus the
//             refund's own final state), and an amount or currency that does not match the refund is rejected.
//
// What a successful refund does to licences: a line refunded in full, or an order refunded in full, has its keys REVOKED (never
// returned to the pool: a key that was assigned may have been seen, and the supplier's terms decide whether it can be resold), and
// keys still only reserved for the order are released. A partial refund that is not tied to a line leaves licences alone.

import { inTransaction, type Prisma, type PrismaClient } from "../db/prisma";
import { setPaymentStatus, transitionOrder, type Order } from "../commerce/order";
import { PaymentMismatchError, PaymentNotConfiguredError, PaymentProviderError, type PaymentProvider, type ProviderEvent } from "../commerce/payment";
import { checkRefundAmount, committedCents, LATE_CAPTURE_REFUND_REASON, lateCaptureRefundAlert, refundableCents, succeededCents, type RefundAmountError, type RevealedKeyPolicy } from "../commerce/refund";
import { assertLicenceTransition, assertPaymentTransition, type PaymentStatus } from "../commerce/status";
import { log } from "../logger";
import { refundCompletedEmail } from "../mail/templates";
import { appendAudit, type AuditActor } from "./adminAudit";
import { enqueueEmail } from "./emailOutbox";
import { recordFulfilmentEvents, recordReleases } from "./fulfilmentEvents";
import { raiseException, resolveBySystem } from "./opsExceptions";
import { lockOrder, orderSelect, persistOrderChange, toDomainOrder } from "./orders";
import { activeHold } from "./providerCases";

const refundSelect = { id: true, paymentId: true, orderId: true, orderItemId: true, amountCents: true, currency: true, reason: true, status: true, actor: true, actorEmail: true, providerRefundId: true, providerStatus: true, failureCode: true, attempts: true, createdAt: true, completedAt: true } as const;
export type RefundRow = Prisma.RefundGetPayload<{ select: typeof refundSelect }>;
const paymentSelect = { id: true, orderId: true, provider: true, providerPaymentId: true, amountCents: true, currency: true, status: true } as const;

type AnyDb = PrismaClient | Prisma.TransactionClient;
const SETTLED: readonly PaymentStatus[] = ["paid", "partially_refunded"];
const storedKey = (paymentId: string, clientKey: string) => `${paymentId}:${clientKey}`;
export const SYSTEM_ACTOR: AuditActor = { adminId: "system", adminEmail: "system@licensehub.invalid", correlationId: null };
const systemActor = (provider: string, eventId: string): AuditActor => ({ adminId: "system", adminEmail: `provider:${provider}`, correlationId: eventId.slice(0, 100) });

export type RefundFailure =
  | "payment_not_found" | "payment_not_refundable" | "invalid_item" | "exceeds_line_total" | "licence_revealed" | "revealed_ack_required"
  /** An earlier refund on this payment failed with an unknown outcome at the provider: retry THAT refund before asking for another. */
  | "refund_outcome_unknown"
  /** The provider reported a refund or dispute for this payment that Tresbizz cannot reconcile (a ProviderCase): no refund is created or sent until an administrator releases the hold. */
  | "payment_on_hold"
  | RefundAmountError;

// ---------- ledger reads ----------

export const listRefundsForOrder = (db: AnyDb, orderId: string) => db.refund.findMany({ where: { orderId }, select: refundSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

/** What the customer may know about refunds on an order: amounts and a coarse state, never provider ids or failure details. */
export interface CustomerRefundState {
  refundedCents: number;
  /** requested, processing, or failed-and-awaiting-support. */
  pendingCents: number;
}
export async function customerRefundStates(db: AnyDb, orderIds: readonly string[]): Promise<Map<string, CustomerRefundState>> {
  const out = new Map<string, CustomerRefundState>();
  if (orderIds.length === 0) return out;
  const groups = await db.refund.groupBy({ by: ["orderId", "status"], where: { orderId: { in: [...orderIds] } }, _sum: { amountCents: true } });
  for (const g of groups) {
    const cur = out.get(g.orderId) ?? { refundedCents: 0, pendingCents: 0 };
    const n = g._sum.amountCents ?? 0;
    if (g.status === "succeeded") cur.refundedCents += n;
    else cur.pendingCents += n;
    out.set(g.orderId, cur);
  }
  return out;
}

// ---------- request ----------

export interface RefundRequest {
  paymentId: string;
  amountCents: number;
  reason: string;
  /** Refund one order line only. Null for a refund of the order as a whole. */
  orderItemId: string | null;
  /** From the Idempotency-Key header: the same (payment, key) is always the same refund. */
  clientKey: string;
  actor: AuditActor;
  revealedPolicy: RevealedKeyPolicy;
  revealedAcknowledged: boolean;
  now: Date;
}
export type RequestOutcome = { ok: true; refund: RefundRow; created: boolean } | { ok: false; code: RefundFailure; refundableCents?: number };

export async function requestRefund(client: PrismaClient, req: RefundRequest): Promise<RequestOutcome> {
  const first = await client.payment.findUnique({ where: { id: req.paymentId }, select: { orderId: true } });
  if (!first) return { ok: false, code: "payment_not_found" };
  return inTransaction(client, async (tx): Promise<RequestOutcome> => {
    await lockOrder(tx, first.orderId);
    return requestRefundInTx(tx, req);
  });
}

/** The body of requestRefund for a caller that already holds the order lock in its own transaction (the late-capture path). */
export async function requestRefundInTx(tx: Prisma.TransactionClient, req: RefundRequest): Promise<RequestOutcome> {
  {
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: req.paymentId }, select: paymentSelect });
    const key = storedKey(payment.id, req.clientKey);
    const repeat = await tx.refund.findUnique({ where: { idempotencyKey: key }, select: refundSelect });
    if (repeat) return { ok: true, refund: repeat, created: false }; // the same request again: nothing is created or re-checked

    if (!SETTLED.includes(payment.status)) return { ok: false, code: "payment_not_refundable" };
    // After the idempotent repeat above (nothing new is created) and under the order lock the hold is written under: a hold and a new refund
    // cannot both be granted. The unknown-outcome rule below still applies once the hold is released.
    if (await activeHold(tx, payment.id)) return { ok: false, code: "payment_on_hold" };
    // The provider may have paid out an earlier refund whose call timed out. A new refund (new id, new provider idempotency key) could
    // then pay the same money twice, so it waits until that refund is retried and its outcome is known.
    if (await tx.refund.findFirst({ where: { paymentId: payment.id, status: "failed", providerStatus: "unknown" }, select: { id: true } })) return { ok: false, code: "refund_outcome_unknown" };
    const ledger = await tx.refund.findMany({ where: { paymentId: payment.id }, select: { status: true, amountCents: true, orderItemId: true } });
    const refundable = refundableCents(payment.amountCents, ledger);
    const bad = checkRefundAmount(req.amountCents, refundable);
    if (bad) return { ok: false, code: bad, refundableCents: refundable };

    const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId }, select: { orderNumber: true, items: { select: { id: true, totalCents: true } } } });
    if (req.orderItemId) {
      const item = order.items.find((i) => i.id === req.orderItemId);
      if (!item) return { ok: false, code: "invalid_item" };
      const lineCommitted = committedCents(ledger.filter((r) => r.orderItemId === item.id));
      if (req.amountCents > item.totalCents - lineCommitted) return { ok: false, code: "exceeds_line_total", refundableCents: Math.max(0, item.totalCents - lineCommitted) };
    }

    // Licences the refund covers: the line's, or all of the order's. A key the customer has been shown ("delivered") is a policy decision.
    const revealed = await tx.licenceAssignment.count({ where: { revokedAt: null, inventory: { status: "delivered" }, orderItem: req.orderItemId ? { id: req.orderItemId, orderId: payment.orderId } : { orderId: payment.orderId } } });
    if (revealed > 0) {
      if (req.revealedPolicy === "deny") return { ok: false, code: "licence_revealed" };
      if (!req.revealedAcknowledged) return { ok: false, code: "revealed_ack_required" };
    }

    const refund = await tx.refund.create({
      data: { paymentId: payment.id, orderId: payment.orderId, orderItemId: req.orderItemId, amountCents: req.amountCents, currency: payment.currency, reason: req.reason, status: "requested", idempotencyKey: key, actor: req.actor.adminId === "system" ? "system" : `admin:${req.actor.adminId}`, actorEmail: req.actor.adminEmail },
      select: refundSelect,
    });
    await appendAudit(tx, req.actor, { action: "refund.request", entityType: "Refund", entityId: refund.id, metadata: { orderNumber: order.orderNumber, orderId: payment.orderId, paymentId: payment.id, amountCents: req.amountCents, currency: payment.currency, reason: req.reason, orderItemId: req.orderItemId, revealedLicences: revealed, revealedAcknowledged: revealed > 0 ? req.revealedAcknowledged : undefined } });
    return { ok: true, refund, created: true };
  }
}

// ---------- execute (hand to the provider) ----------

export type ExecuteOutcome = { ok: true; refund: RefundRow; alreadyInProgress: boolean } | { ok: false; code: "refund_not_found" | "refund_not_executable" | "exceeds_refundable" | "payment_on_hold" };

type Claim =
  | { kind: "refused"; code: "refund_not_executable" | "exceeds_refundable" | "payment_on_hold" }
  | { kind: "done"; refund: RefundRow }
  | { kind: "claimed"; refund: RefundRow; providerPaymentId: string | null; paymentProvider: string };

/**
 * Sends a requested refund (or retries a failed one) to the provider. Safe to call twice: a refund already processing or finished is
 * returned as it is. The provider call happens between two short transactions, never inside one.
 */
/**
 * Which provider sends a refund: one provider, or (with several providers live) a lookup by the provider RECORDED ON THE PAYMENT, so a
 * PayPal payment is always refunded through PayPal and a Stripe payment through Stripe, whatever is offered at checkout today.
 */
export type RefundProvider = PaymentProvider | ((paymentProvider: string) => PaymentProvider);

export async function executeRefund(client: PrismaClient, refundId: string, providerOrLookup: RefundProvider, actor: AuditActor, now: Date): Promise<ExecuteOutcome> {
  const found = await client.refund.findUnique({ where: { id: refundId }, select: { orderId: true } });
  if (!found) return { ok: false, code: "refund_not_found" };

  // 1. claim it: requested/failed -> processing, under the order lock
  const claim = await inTransaction(client, async (tx): Promise<Claim> => {
    await lockOrder(tx, found.orderId);
    const refund = await tx.refund.findUniqueOrThrow({ where: { id: refundId }, select: refundSelect });
    if (refund.status === "processing" || refund.status === "succeeded") return { kind: "done", refund };
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId }, select: paymentSelect });
    if (!SETTLED.includes(payment.status)) return { kind: "refused", code: "refund_not_executable" };
    // Neither a first send nor a retry (including the retry of an unknown outcome) goes to the provider while a case holds this payment. A
    // refund already processing or succeeded returned above and is untouched: the hold never rewrites what the ledger already says.
    if (await activeHold(tx, payment.id)) return { kind: "refused", code: "payment_on_hold" };
    const retry = refund.status === "failed";
    if (retry) {
      // A failed refund gave its amount back; taking it again must still fit.
      const others = await tx.refund.findMany({ where: { paymentId: payment.id, id: { not: refund.id } }, select: { status: true, amountCents: true } });
      if (refund.amountCents > refundableCents(payment.amountCents, others)) return { kind: "refused", code: "exceeds_refundable" };
    }
    const next = await tx.refund.update({ where: { id: refund.id }, data: { status: "processing", attempts: { increment: 1 }, failureCode: null, completedAt: null }, select: refundSelect });
    await appendAudit(tx, actor, { action: retry ? "refund.retry" : "refund.process", entityType: "Refund", entityId: refund.id, metadata: { orderId: refund.orderId, paymentId: refund.paymentId, amountCents: refund.amountCents, currency: refund.currency, attempt: next.attempts } });
    return { kind: "claimed", refund: next, providerPaymentId: payment.providerPaymentId, paymentProvider: payment.provider };
  });
  if (claim.kind === "refused") return { ok: false, code: claim.code };
  if (claim.kind === "done") return { ok: true, refund: claim.refund, alreadyInProgress: true };

  // 2. the provider (no transaction open). The refund id is the idempotency key.
  //    A failure is recorded with what is known about it (providerStatus): "not_sent" (nothing reached a provider), "rejected" (the
  //    provider answered and did nothing) or "unknown" (it may have acted: timeout, dropped connection, provider 5xx). An unknown one
  //    blocks NEW refunds on the payment until it is retried (requestRefundInTx), because only the same refund id is safe to resend.
  let result: Awaited<ReturnType<PaymentProvider["refundPayment"]>> | { failure: string; providerStatus: "not_sent" | "rejected" | "unknown" };
  const provider = typeof providerOrLookup === "function" ? providerOrLookup(claim.paymentProvider) : providerOrLookup;
  if (!claim.providerPaymentId || claim.paymentProvider !== provider.key) result = { failure: "provider_not_configured", providerStatus: "not_sent" };
  else {
    try {
      result = await provider.refundPayment({ providerPaymentId: claim.providerPaymentId, amountCents: claim.refund.amountCents, idempotencyKey: claim.refund.id });
    } catch (e) {
      if (e instanceof PaymentNotConfiguredError) result = { failure: "provider_not_configured", providerStatus: "not_sent" };
      else if (e instanceof PaymentProviderError && e.outcome === "not_done") result = { failure: "provider_rejected", providerStatus: "rejected" };
      else if (e instanceof PaymentProviderError && e.reason === "timeout") result = { failure: "provider_timeout", providerStatus: "unknown" };
      else result = { failure: "provider_error", providerStatus: "unknown" };
      if (!(e instanceof PaymentNotConfiguredError)) log("error", "refund.provider_error", { refundId, failure: result.failure, reason: e instanceof PaymentProviderError ? e.reason : "unclassified", message: e instanceof Error ? e.message.slice(0, 120) : "unknown" });
    }
  }

  // 3. record what the provider said, under the lock again
  return inTransaction(client, async (tx): Promise<ExecuteOutcome> => {
    await lockOrder(tx, found.orderId);
    const cur = await tx.refund.findUniqueOrThrow({ where: { id: refundId }, select: refundSelect });
    if (cur.status !== "processing") return { ok: true, refund: cur, alreadyInProgress: true }; // a webhook got there first
    if ("failure" in result) {
      const failed = await tx.refund.update({ where: { id: refundId }, data: { status: "failed", failureCode: result.failure, providerStatus: result.providerStatus, completedAt: now }, select: refundSelect });
      await appendAudit(tx, actor, { action: "refund.fail", entityType: "Refund", entityId: refundId, metadata: { orderId: cur.orderId, amountCents: cur.amountCents, currency: cur.currency, failureCode: result.failure } });
      return { ok: true, refund: failed, alreadyInProgress: false };
    }
    const accepted = await tx.refund.update({ where: { id: refundId }, data: { providerRefundId: result.providerRefundId, providerStatus: result.status ?? "processing" }, select: refundSelect });
    if (result.status === "succeeded") return { ok: true, refund: await completeRefund(tx, accepted.id, actor, now), alreadyInProgress: false };
    return { ok: true, refund: accepted, alreadyInProgress: false };
  });
}

// ---------- completion (the only place money is considered returned) ----------

/**
 * Marks a processing (or provider-confirmed failed) refund succeeded and applies it: payment and order status, then licences.
 * Call inside a transaction that holds the order lock. Throws PaymentMismatchError if the payment could not hold it.
 */
async function completeRefund(tx: Prisma.TransactionClient, refundId: string, audit: AuditActor, now: Date): Promise<RefundRow> {
  const refund = await tx.refund.findUniqueOrThrow({ where: { id: refundId }, select: refundSelect });
  if (refund.status === "succeeded") return refund;
  const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId }, select: paymentSelect });
  const ledger = await tx.refund.findMany({ where: { paymentId: payment.id }, select: { id: true, status: true, amountCents: true, orderItemId: true } });
  const totalAfter = succeededCents(ledger) + refund.amountCents;
  if (!SETTLED.includes(payment.status) || totalAfter > payment.amountCents) throw new PaymentMismatchError("the refunds would exceed the captured payment");

  const done = await tx.refund.update({ where: { id: refund.id }, data: { status: "succeeded", providerStatus: "succeeded", failureCode: null, completedAt: now }, select: refundSelect });
  const full = totalAfter === payment.amountCents;
  const paymentTo: PaymentStatus = full ? "refunded" : "partially_refunded";
  if (payment.status !== paymentTo) {
    assertPaymentTransition(payment.status, paymentTo);
    await tx.payment.update({ where: { id: payment.id }, data: { status: paymentTo } });
  }
  const before: Order = toDomainOrder(await tx.order.findUniqueOrThrow({ where: { id: refund.orderId }, select: orderSelect }));
  const orderTo = full ? "refunded" : "partially_refunded";
  const paid = setPaymentStatus(before, paymentTo);
  // An order that had already failed or been cancelled (money captured after the fact) is final: only its payment state moves.
  const after = before.status === orderTo || before.status === "failed" || before.status === "cancelled" ? paid : transitionOrder(paid, orderTo, { id: refund.actor }, `refund ${refund.id} completed`, now);
  await persistOrderChange(tx, before, after);

  // Licences: a line refunded in full, or the whole order refunded in full.
  const itemIds = new Set<string>();
  if (full) before.items.forEach((i) => itemIds.add(i.id));
  else if (refund.orderItemId) {
    const line = before.items.find((i) => i.id === refund.orderItemId);
    const lineRefunded = succeededCents(ledger.filter((r) => r.orderItemId === refund.orderItemId)) + refund.amountCents;
    if (line && lineRefunded >= line.totalCents) itemIds.add(line.id);
  }
  const revoked = itemIds.size ? await withdrawLicences(tx, refund.orderId, [...itemIds], `refund ${refund.id}`, refund.actor, now) : 0;
  if (before.status === "failed" || before.status === "cancelled") await resolveBySystem(tx, `late_capture:${refund.paymentId}`, `refund ${refund.id} completed: the provider confirmed the refund`, now);
  // A refund that earlier failed or had an unknown outcome has now been confirmed by the provider.
  await resolveBySystem(tx, `late_capture_refund_failed:${refund.id}`, `refund ${refund.id} completed: the provider confirmed the refund`, now);
  await appendAudit(tx, audit, { action: "refund.complete", entityType: "Refund", entityId: refund.id, metadata: { orderId: refund.orderId, paymentId: refund.paymentId, amountCents: refund.amountCents, currency: refund.currency, paymentStatus: paymentTo, orderStatus: orderTo, licencesRevoked: revoked, providerRefundId: refund.providerRefundId } });
  // The customer is told once the money is confirmed, in this same transaction (the message exists if and only if the refund is recorded as
  // succeeded), once per refund however often the provider's confirmation is redelivered.
  const customer = await tx.customer.findUnique({ where: { id: before.customerId }, select: { email: true } });
  if (customer) {
    const mail = refundCompletedEmail({ orderNumber: before.orderNumber, amountCents: refund.amountCents, currency: refund.currency, full, licencesWithdrawn: revoked > 0 });
    await enqueueEmail(tx, { template: "refund_completed", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `refund-completed:${refund.id}`, orderId: refund.orderId }, now);
  }
  return done;
}

/** Revokes the assigned/delivered keys of these order items and releases keys that were only reserved. Returns how many were revoked. */
async function withdrawLicences(tx: Prisma.TransactionClient, orderId: string, itemIds: string[], reason: string, actor: string, now: Date): Promise<number> {
  const assignments = await tx.licenceAssignment.findMany({ where: { orderItemId: { in: itemIds }, revokedAt: null }, select: { inventoryId: true, orderItemId: true, inventory: { select: { status: true } } } });
  const live = assignments.filter((a) => a.inventory.status === "assigned" || a.inventory.status === "delivered");
  for (const a of live) assertLicenceTransition(a.inventory.status, "revoked");
  if (live.length) {
    const ids = live.map((a) => a.inventoryId);
    await tx.licenceInventory.updateMany({ where: { id: { in: ids } }, data: { status: "revoked" } });
    await tx.licenceAssignment.updateMany({ where: { inventoryId: { in: ids } }, data: { revokedAt: now } });
    const byItem = new Map<string, string[]>();
    for (const a of live) byItem.set(a.orderItemId, [...(byItem.get(a.orderItemId) ?? []), a.inventoryId]);
    await recordFulfilmentEvents(tx, [...byItem].map(([orderItemId, licenceIds]) => ({ orderId, orderItemId, type: "licence_revoked" as const, actor, detail: { reason, quantity: licenceIds.length, licenceIds } })));
  }
  const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: { in: itemIds }, status: "reserved" }, select: { id: true, reservedForOrderItemId: true } });
  if (held.length) {
    await tx.licenceInventory.updateMany({ where: { id: { in: held.map((k) => k.id) }, status: "reserved" }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
    await recordReleases(tx, held, reason, actor);
  }
  return live.length;
}

// ---------- provider events ----------

export const isRefundEvent = (e: ProviderEvent) => e.type === "refund.succeeded" || e.type === "refund.failed" || e.type === "payment.refunded";

export const findRefundByProviderRef = (db: AnyDb, paymentId: string, providerRefundId: string) => db.refund.findUnique({ where: { paymentId_providerRefundId: { paymentId, providerRefundId } }, select: { id: true } });

/**
 * Applies a verified refund event inside the caller's transaction (which holds the order lock and has recorded the event id).
 *   refund.succeeded / refund.failed  complete or fail the matching ledger row
 *   payment.refunded                  a refund the provider made on its own (cumulative total): recorded as a succeeded ledger row
 */
export async function applyRefundEvent(tx: Prisma.TransactionClient, provider: string, paymentId: string, event: ProviderEvent, now: Date): Promise<"applied" | "ignored"> {
  const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: paymentSelect });
  if (event.currency !== payment.currency) throw new PaymentMismatchError("event currency does not match the payment");
  const audit = systemActor(provider, event.id);

  if (event.type === "payment.refunded") {
    const total = event.refundedCents ?? event.amountCents;
    if (total <= 0 || total > payment.amountCents) throw new PaymentMismatchError("refunded amount is out of range");
    if (!SETTLED.includes(payment.status)) return "ignored"; // nothing to refund yet, or already fully refunded
    // The provider's cumulative total already includes every refund it has accepted: the confirmed ones, and our own that are in flight
    // with its reference (a provider commonly sends this event AND refund.succeeded for the same refund). Only the difference is new.
    const ledger = await tx.refund.findMany({ where: { paymentId }, select: { status: true, amountCents: true, providerRefundId: true } });
    const known = succeededCents(ledger) + ledger.filter((r) => r.status === "processing" && r.providerRefundId !== null).reduce((n, r) => n + r.amountCents, 0);
    const delta = total - known;
    if (delta <= 0) return "ignored"; // a replay, an older total, or a refund we already hold
    const row = await tx.refund.create({ data: { paymentId, orderId: payment.orderId, amountCents: delta, currency: payment.currency, reason: "refund reported by the payment provider", status: "processing", idempotencyKey: `evt:${provider}:${event.id}`, actor: `provider:${provider}`, providerStatus: "succeeded" }, select: { id: true } });
    await completeRefund(tx, row.id, audit, now);
    return "applied";
  }

  const refund = event.providerRefundId ? await tx.refund.findUnique({ where: { paymentId_providerRefundId: { paymentId, providerRefundId: event.providerRefundId } }, select: refundSelect }) : null;
  if (!refund) throw new PaymentMismatchError("event is for an unknown refund");
  if (event.amountCents !== refund.amountCents) throw new PaymentMismatchError("event amount does not match the refund");
  if (event.type === "refund.succeeded") {
    if (refund.status === "succeeded") return "ignored";
    await completeRefund(tx, refund.id, audit, now);
    return "applied";
  }
  // refund.failed
  if (refund.status !== "processing") return "ignored"; // already finished (a failure cannot undo a success)
  await tx.refund.update({ where: { id: refund.id }, data: { status: "failed", failureCode: (event.failureCode ?? "provider_declined").slice(0, 60), providerStatus: "failed", completedAt: now } });
  await appendAudit(tx, audit, { action: "refund.fail", entityType: "Refund", entityId: refund.id, metadata: { orderId: refund.orderId, amountCents: refund.amountCents, currency: refund.currency, failureCode: event.failureCode ?? "provider_declined" } });
  // A late capture's refund that the provider accepted and then failed leaves the customer unrefunded and `late_capture` open: say so in the
  // same transaction (an administrator's own refund failing is already visible on the order's refund panel).
  if (refund.reason.startsWith(LATE_CAPTURE_REFUND_REASON)) {
    await raiseException(tx, {
      type: "late_capture_refund_failed",
      severity: "critical",
      summary: lateCaptureRefundAlert("failed_after_acceptance", event.failureCode ?? "provider_declined"),
      orderId: refund.orderId,
      paymentId: refund.paymentId,
      detail: { refundId: refund.id, problem: "failed_after_acceptance", code: (event.failureCode ?? "provider_declined").slice(0, 60) },
      dedupeKey: `late_capture_refund_failed:${refund.id}`,
    });
  }
  return "applied";
}
