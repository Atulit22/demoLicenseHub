// Refund rules as pure functions: no database, no provider. Money is integer minor units (cents) throughout.
//
//   refundable = captured payment amount - every refund that is requested, processing or succeeded
//
// A failed refund gives its amount back to the pool (and may be retried, which takes it again). The repository evaluates these
// rules under the order row lock, so two requests can never both be granted the same remaining amount.

export const REFUND_STATUSES = ["requested", "processing", "succeeded", "failed"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/**
 * requested -> processing -> succeeded | failed; failed -> processing (a retry). succeeded is final.
 * failed -> succeeded exists for one reason: the provider is the source of truth, so its confirmation of a refund recorded locally
 * as failed (for example after a timeout) completes it, provided the payment still has the room (checked where it is applied).
 */
export const REFUND_TRANSITIONS: Readonly<Record<RefundStatus, readonly RefundStatus[]>> = {
  requested: ["processing", "failed"],
  processing: ["succeeded", "failed"],
  failed: ["processing", "succeeded"],
  succeeded: [],
};
export const canTransitionRefund = (from: RefundStatus, to: RefundStatus) => REFUND_TRANSITIONS[from].includes(to);

/** Refunds whose amount is spoken for (money has moved, or is on its way). */
export const COMMITTED_REFUND_STATUSES: readonly RefundStatus[] = ["requested", "processing", "succeeded"];

export interface LedgerRefund {
  status: RefundStatus;
  amountCents: number;
}

export const committedCents = (refunds: readonly LedgerRefund[]) => refunds.filter((r) => COMMITTED_REFUND_STATUSES.includes(r.status)).reduce((n, r) => n + r.amountCents, 0);
export const succeededCents = (refunds: readonly LedgerRefund[]) => refunds.filter((r) => r.status === "succeeded").reduce((n, r) => n + r.amountCents, 0);
export const refundableCents = (paymentAmountCents: number, refunds: readonly LedgerRefund[]) => Math.max(0, paymentAmountCents - committedCents(refunds));

export type RefundAmountError = "invalid_amount" | "exceeds_refundable";

/** An amount is a positive whole number of cents no greater than what is still refundable. */
export function checkRefundAmount(amountCents: unknown, refundable: number): RefundAmountError | null {
  if (typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents <= 0) return "invalid_amount";
  return amountCents > refundable ? "exceeds_refundable" : null;
}

/** Policy for a refund that covers a licence the customer has already been shown. "deny" until the client decides otherwise. */
export type RevealedKeyPolicy = "deny" | "allow";
export const parseRevealedKeyPolicy = (raw: string | undefined): RevealedKeyPolicy => (raw === "allow" ? "allow" : "deny");
