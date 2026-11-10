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

/** Start of the reason on a refund LicenseHub requests by itself for money that arrived after its order had failed or been cancelled. */
export const LATE_CAPTURE_REFUND_REASON = "late capture";

/**
 * Why the automatic refund of a late capture is NOT confirmed:
 *   unknown_outcome         the provider did not answer (timeout, dropped connection, 5xx): it MAY have refunded already
 *   rejected                the provider answered and refused (nothing was refunded by that attempt)
 *   failed_after_acceptance the provider accepted the refund, then reported it failed (a verified refund.failed event)
 *   not_sent                nothing reached a provider (none configured, or no provider reference)
 */
export type LateCaptureRefundProblem = "unknown_outcome" | "rejected" | "failed_after_acceptance" | "not_sent";

/**
 * The text an operator reads in Admin > Exceptions (which shows only the summary). It never says the customer was refunded, and for an
 * unknown outcome it tells them to look at the provider BEFORE any retry or manual refund. The retry it recommends is LicenseHub's own: it
 * reuses the refund's id, and the Stripe adapter first looks for a refund Stripe already holds for that id (carried in its metadata, among
 * the latest 100 refunds of the payment), so it cannot pay twice even after Stripe's idempotency keys (kept at least 24 hours) are gone.
 * A refund made by hand at the provider is detected (a provider case: an alert and a refund hold, repositories/providerCases.ts) but NOT booked in
 * the ledger, so this refund would stay unresolved until an administrator reconciles it by hand.
 */
export function lateCaptureRefundAlert(problem: LateCaptureRefundProblem, code?: string | null): string {
  const why = (code ?? "").replace(/[^A-Za-z0-9_. -]/g, "").slice(0, 60);
  const retry = "Then use Retry on this refund (order page, refunds panel): it reuses the same refund id and first looks for the refund Stripe already holds for it, so it cannot pay twice, even after Stripe's 24-hour idempotency window.";
  switch (problem) {
    case "unknown_outcome":
      return `Late-capture refund: the provider did not say whether it refunded the customer, so it MAY ALREADY HAVE BEEN REFUNDED. FIRST open this payment at Stripe and read its Refunds. If a refund for the full amount exists, do NOT refund again by hand. ${retry} A refund made by hand at Stripe is not booked here: it is flagged as a provider case that holds refunds for the payment, and this refund stays unresolved.`;
    case "rejected":
      return `Late-capture refund: Stripe REFUSED the refund${why ? ` (${why})` : ""}; that attempt returned nothing to the customer. Check this payment at Stripe first (it may already be refunded another way), fix the cause, then use Retry on this refund (order page, refunds panel). If it cannot be refunded at Stripe, arrange another way to return the money and say so when resolving.`;
    case "failed_after_acceptance":
      return `Late-capture refund: Stripe accepted the refund and then reported it FAILED${why ? ` (${why})` : ""}. The customer has NOT been refunded by it. Check this payment at Stripe first. ${retry} If Stripe cannot refund it, arrange another way to return the money and say so when resolving.`;
    case "not_sent":
      return `Late-capture refund: it was not sent to any payment provider${why ? ` (${why})` : ""}, so the customer has NOT been refunded. Fix the provider configuration, then use Retry on this refund (order page, refunds panel).`;
  }
}
