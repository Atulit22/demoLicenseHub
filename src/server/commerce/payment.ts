// Payment abstraction. The order and payment records know a provider only by a plain key ("stripe", ...)
// and the provider's own payment id; nothing provider-specific is stored or imported here. Providers live in
// ./providers (stripe.ts for real money, fake.ts for development) and are chosen by providers/index.ts.
//
// Never stored or handled here: card numbers, CVV, or any raw payment credential. Card entry happens on
// the provider's hosted page; LicenseHub only sees the provider's references and statuses.

import type { Currency } from "./money";
import { setPaymentStatus, transitionOrder, type Order } from "./order";
import { assertPaymentTransition, TransitionError, type PaymentStatus } from "./status";

// ---------- provider interface ----------

export interface CreateCheckoutInput {
  orderId: string;
  orderNumber: string;
  amountCents: number;
  currency: Currency;
  /** The provider must treat a repeated key as the same request, not a second charge. */
  idempotencyKey: string;
  successUrl: string;
  cancelUrl: string;
}

export interface ProviderPaymentState {
  status: Extract<PaymentStatus, "pending" | "authorized" | "paid" | "failed">;
  amountCents: number;
  currency: Currency;
}

export type ProviderEventType = "payment.pending" | "payment.authorized" | "payment.paid" | "payment.failed" | "payment.refunded" | "refund.succeeded" | "refund.failed";

/** A provider webhook after signature verification, in LicenseHub's own vocabulary. */
export interface ProviderEvent {
  /** The provider's unique event id; the basis for replay protection. */
  id: string;
  type: ProviderEventType;
  providerPaymentId: string;
  amountCents: number;
  currency: Currency;
  /** For payment.refunded: the total refunded so far. */
  refundedCents?: number;
  /** For refund.succeeded / refund.failed: the provider's id of that refund (amountCents is then the REFUND amount). */
  providerRefundId?: string;
  failureCode?: string;
}

export interface PaymentProvider {
  readonly key: string;
  createCheckout(input: CreateCheckoutInput): Promise<{ providerPaymentId: string; redirectUrl: string | null }>;
  retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState>;
  refundPayment(input: { providerPaymentId: string; amountCents: number; idempotencyKey: string }): Promise<{ providerRefundId: string; /** "processing" (the default) = accepted, not yet paid out: only a refund.succeeded event completes it. */ status?: "processing" | "succeeded" }>;
  /** Must verify the signature over the RAW body and throw WebhookVerificationError when it does not match. */
  verifyWebhook(input: { rawBody: string; headers: Readonly<Record<string, string | undefined>> }): ProviderEvent;
}

export class PaymentNotConfiguredError extends Error {
  constructor() {
    super("No payment provider is configured");
    this.name = "PaymentNotConfiguredError";
  }
}
export class WebhookVerificationError extends Error {
  constructor(message = "webhook signature could not be verified") {
    super(message);
    this.name = "WebhookVerificationError";
  }
}
/** A correctly signed webhook this application has no use for (another event type, a refund made outside LicenseHub). Answered 200, changes nothing. */
export class IgnoredWebhookEvent extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`ignored webhook event: ${reason}`);
    this.name = "IgnoredWebhookEvent";
    this.reason = reason;
  }
}
/**
 * A provider call that did not succeed, classified by what is known about its effect:
 *   "not_done"  the provider answered and certainly did nothing (a refusal, invalid request, rate limit).
 *   "unknown"   the request may have been acted on: a timeout, a dropped connection or a provider-side 5xx. Only a retry with the SAME
 *               idempotency key (or a lookup at the provider) settles it; a different request could do the same thing twice.
 * `reason` is a short machine code for logs and the ledger; it never carries secrets.
 */
export class PaymentProviderError extends Error {
  readonly outcome: "not_done" | "unknown";
  readonly reason: string;
  constructor(outcome: "not_done" | "unknown", reason: string, message = `payment provider call failed (${outcome}: ${reason})`) {
    super(message);
    this.name = "PaymentProviderError";
    this.outcome = outcome;
    this.reason = reason;
  }
}
export class PaymentMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentMismatchError";
  }
}

/** Refuses everything. Used until a real provider is registered, so nothing can silently "succeed". */
export const unconfiguredPaymentProvider: PaymentProvider = {
  key: "unconfigured",
  createCheckout: () => Promise.reject(new PaymentNotConfiguredError()),
  retrievePayment: () => Promise.reject(new PaymentNotConfiguredError()),
  refundPayment: () => Promise.reject(new PaymentNotConfiguredError()),
  verifyWebhook: () => {
    throw new PaymentNotConfiguredError();
  },
};

const registry = new Map<string, PaymentProvider>();
export function registerPaymentProvider(provider: PaymentProvider): void {
  registry.set(provider.key, provider);
}
export function getPaymentProvider(key: string | null): PaymentProvider {
  return (key && registry.get(key)) || unconfiguredPaymentProvider;
}

// ---------- payment record ----------

export interface PaymentRecord {
  id: string;
  orderId: string;
  provider: string;
  providerPaymentId: string | null;
  idempotencyKey: string;
  amountCents: number;
  currency: Currency;
  status: PaymentStatus;
  failureCode: string | null;
}

/**
 * Starts a payment for an order. The amount is always the order's server-side total; there is no
 * amount parameter. Repeating the call with the same idempotency key returns the existing payment
 * and changes nothing, so a double-clicked button or a retried request cannot create a second charge.
 */
export function beginPayment(input: { order: Order; existing: readonly PaymentRecord[]; idempotencyKey: string; paymentId: string; provider: string; now: Date }): { order: Order; payment: PaymentRecord; created: boolean } {
  const { order, existing, idempotencyKey } = input;
  const repeat = existing.find((p) => p.idempotencyKey === idempotencyKey);
  if (repeat) return { order, payment: repeat, created: false };
  if (order.totalCents <= 0) throw new PaymentMismatchError("order total must be positive to take a payment");
  if (existing.some((p) => p.status === "pending" || p.status === "authorized" || p.status === "paid")) throw new PaymentMismatchError("order already has an open or settled payment");
  const payment: PaymentRecord = { id: input.paymentId, orderId: order.id, provider: input.provider, providerPaymentId: null, idempotencyKey, amountCents: order.totalCents, currency: order.currency, status: "pending", failureCode: null };
  const next = transitionOrder(setPaymentStatus(order, "pending"), "payment_pending", { id: "system" }, `payment started with ${input.provider}`, input.now);
  return { order: next, payment, created: true };
}

export type ApplyOutcome = { outcome: "applied" | "duplicate" | "ignored"; order: Order; payment: PaymentRecord; reason?: string };

/**
 * Applies a verified provider event. Events are matched to the payment by provider id, amount and
 * currency (a mismatch throws: it needs a human), applied at most once per event id, and ignored when
 * they arrive out of order (e.g. a "paid" after "failed"), because the state machines refuse the move.
 */
export function applyProviderEvent(input: { order: Order; payment: PaymentRecord; event: ProviderEvent; processedEventIds: ReadonlySet<string>; now: Date }): ApplyOutcome {
  const { order, payment, event, now } = input;
  if (input.processedEventIds.has(event.id)) return { outcome: "duplicate", order, payment };
  if (payment.providerPaymentId !== null && payment.providerPaymentId !== event.providerPaymentId) throw new PaymentMismatchError("event is for a different provider payment");
  if (event.currency !== payment.currency) throw new PaymentMismatchError("event currency does not match the payment");
  if (event.type !== "payment.refunded" && event.amountCents !== payment.amountCents) throw new PaymentMismatchError("event amount does not match the payment");

  try {
    const bound = payment.providerPaymentId === null ? { ...payment, providerPaymentId: event.providerPaymentId } : payment;
    switch (event.type) {
      case "payment.pending":
        return { outcome: "applied", order, payment: bound };
      case "payment.authorized": {
        assertPaymentTransition(bound.status, "authorized");
        return { outcome: "applied", order: setPaymentStatus(order, "authorized"), payment: { ...bound, status: "authorized" } };
      }
      case "payment.paid": {
        assertPaymentTransition(bound.status, "paid");
        const paid = setPaymentStatus(order, "paid");
        const next = paid.status === "payment_pending" ? transitionOrder(paid, "paid", { id: "webhook" }, "payment confirmed", now) : paid;
        return { outcome: "applied", order: next, payment: { ...bound, status: "paid" } };
      }
      case "payment.failed": {
        assertPaymentTransition(bound.status, "failed");
        const failed = setPaymentStatus(order, "failed");
        const next = failed.status === "payment_pending" ? transitionOrder(failed, "failed", { id: "webhook" }, event.failureCode ?? "payment failed", now) : failed;
        return { outcome: "applied", order: next, payment: { ...bound, status: "failed", failureCode: event.failureCode ?? null } };
      }
      case "refund.succeeded":
      case "refund.failed":
        // Refund events are applied to the refund ledger by the repository (refunds.ts), never to the payment alone.
        return { outcome: "ignored", order, payment, reason: "refund events are handled by the refund ledger" };
      case "payment.refunded": {
        const refunded = event.refundedCents ?? event.amountCents;
        if (refunded <= 0 || refunded > payment.amountCents) throw new PaymentMismatchError("refunded amount is out of range");
        const to: PaymentStatus = refunded === payment.amountCents ? "refunded" : "partially_refunded";
        assertPaymentTransition(bound.status, to);
        const orderTo = to === "refunded" ? "refunded" : "partially_refunded";
        return { outcome: "applied", order: transitionOrder(setPaymentStatus(order, to), orderTo, { id: "webhook" }, "refund recorded", now), payment: { ...bound, status: to } };
      }
    }
  } catch (e) {
    if (e instanceof TransitionError) return { outcome: "ignored", order, payment, reason: e.message };
    throw e;
  }
}
