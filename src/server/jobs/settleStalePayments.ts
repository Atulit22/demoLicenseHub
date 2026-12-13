// Settles payments the provider never told us about (C2). A payment stays "pending" when the customer abandoned the payment page, or when
// the provider's webhook was lost. Once the hold it was started under has long run out (hold + a grace period) this job asks the PROVIDER
// what happened, through the same event processing a webhook uses (so every rule and the replay ledger apply):
//
//   provider says paid      -> the order is paid and fulfilled (or, if the order had already failed, it is a LATE CAPTURE: refund + exception)
//   provider says failed    -> the payment and order fail; the keys go back to stock
//   still pending/unknown   -> left alone until STALE_GIVE_UP_MS, then the payment and order are failed, the keys released, an
//                              exception is raised and the customer is emailed. (If the provider captured the money after that, the
//                              late-capture path refunds it.)
//
// Idempotent and safe to run concurrently: events carry fixed ids (the ledger drops repeats) and failing re-checks status under the order lock.

import { loadConfig } from "../commerce/config";
import { log } from "../logger";
import { paymentFailedEmail } from "../mail/templates";
import { enqueueEmail } from "../repositories/emailOutbox";
import { raiseException } from "../repositories/opsExceptions";
import { failStartedPayment, findStalePayments, settleProviderEvent, type StalePayment } from "../repositories/payments";
import type { JobContext, JobSummary } from "./index";

/** After the hold a payment was started under, wait this long before asking the provider (it may still be on its way). */
export const STALE_GRACE_MS = 10 * 60_000;
/** A payment the provider still has not settled after this long is given up on. */
export const STALE_GIVE_UP_MS = 24 * 3_600_000;

export async function settleStalePayments(ctx: JobContext): Promise<JobSummary> {
  const now = ctx.now();
  const config = loadConfig(ctx.env);
  const providerOf = (key: string) => (ctx.providerFor ? ctx.providerFor(key) : ctx.payments);
  const stale = await findStalePayments(ctx.db, new Date(now.getTime() - (config.paymentHoldMs + STALE_GRACE_MS)));
  const out = { checked: stale.length, settledPaid: 0, settledFailed: 0, stillPending: 0, givenUp: 0, providerErrors: 0, missingReference: 0, closedUncaptured: 0 };

  for (const p of stale) {
    const age = now.getTime() - p.createdAt.getTime();
    if (!p.providerPaymentId) {
      // Tresbizz cannot ask the provider about a checkout it holds no reference to, so this payment can never be settled by this job. Say so
      // NOW (not only when it is given up on), once per payment; it closes itself if a verified event later recovers the reference.
      out.missingReference++;
      await raiseException(ctx.db, {
        type: "payment_reference_missing",
        severity: "critical",
        summary: "A payment started more than its hold ago has NO provider reference, so Tresbizz cannot ask the provider whether it was paid. Do not assume nothing was charged: find the checkout at the provider and reconcile it (docs/PAYMENTS-STRIPE.md, \"A payment with no provider reference\"). This closes by itself if a verified provider event recovers the reference.",
        orderId: p.orderId,
        paymentId: p.id,
        detail: { provider: p.provider, status: p.status, amountCents: p.amountCents, currency: p.currency, startedAt: p.createdAt.toISOString(), ageMinutes: Math.round(age / 60_000) },
        dedupeKey: `payment_reference_missing:${p.id}`,
      }).catch((e: unknown) => log("error", "payment.stale.exception_failed", { error: e instanceof Error ? e.name : "unknown" }));
    }
    let reported: "paid" | "failed" | "pending" | "authorized" | null = null;
    const provider = providerOf(p.provider);
    if (p.providerPaymentId && p.provider === provider.key) {
      try {
        const state = await provider.retrievePayment(p.providerPaymentId);
        reported = state.status;
        // UNCAPTURED (PayPal: created or approved, never captured): no money has moved and none can, because this server refuses to capture
        // once the hold is gone, and it is gone (this job only sees payments older than hold + grace). Close it now instead of in 24 hours,
        // so the order fails and the customer is not left waiting. A capture that is PENDING is money in flight and is NOT closed here.
        const closeUncaptured = state.status === "pending" && state.uncaptured === true;
        if (state.status === "paid" || state.status === "failed" || closeUncaptured) {
          const type = state.status === "paid" ? "payment.paid" : "payment.failed";
          // The amount comes from the PROVIDER's answer: a figure that differs from our payment is rejected by the event rules, never applied.
          const settled = await settleProviderEvent(ctx.db, provider.key, { id: `evt_reconcile_${p.id}_${type}`, type, providerPaymentId: p.providerPaymentId, amountCents: state.amountCents, currency: state.currency, ...(type === "payment.failed" ? { failureCode: closeUncaptured ? "checkout_abandoned" : "provider_reported_failed" } : {}), ...(state.transactionId ? { transactionId: state.transactionId } : {}) }, now, { provider, siteUrl: config.siteUrl });
          if (settled.outcome === "applied" || settled.outcome === "duplicate" || settled.outcome === "late_capture") {
            if (state.status === "paid") out.settledPaid++;
            else if (closeUncaptured) out.closedUncaptured++;
            else out.settledFailed++;
            continue;
          }
          log("warn", "payment.stale.not_applied", { paymentId: p.id, outcome: settled.outcome });
        }
      } catch (e) {
        out.providerErrors++;
        log("warn", "payment.stale.provider_error", { paymentId: p.id, error: e instanceof Error ? e.name : "unknown" });
      }
    }
    if (age < STALE_GIVE_UP_MS) {
      out.stillPending++;
      continue;
    }
    if (await giveUp(ctx, p, reported)) out.givenUp++;
  }
  return out;
}

/** The provider never settled it in 24 hours: close it, free the keys, tell the customer, and put it in front of a person. */
async function giveUp(ctx: JobContext, p: StalePayment, reported: string | null): Promise<boolean> {
  const now = ctx.now();
  const siteUrl = loadConfig(ctx.env).siteUrl;
  const noRef = p.providerPaymentId === null;
  const exceptionDraft = { type: "payment_stale", severity: noRef ? ("critical" as const) : ("warning" as const), summary: noRef ? "A payment with NO provider reference was closed after 24 hours without the provider ever being asked (Tresbizz could not). If the customer paid at the provider, the money is not accounted for here: reconcile it (docs/PAYMENTS-STRIPE.md)." : `A payment was never settled by the provider and was closed after 24 hours (provider last reported: ${reported ?? "nothing"}).`, orderId: p.orderId, paymentId: p.id, detail: { provider: p.provider, reported, status: p.status, providerReferenceStored: p.providerPaymentId !== null }, dedupeKey: `payment_stale:${p.id}` };
  if (p.status === "authorized") {
    // Authorised money is the provider's to capture or release; closing the order under it could strand a charge. A person decides.
    return raiseException(ctx.db, { ...exceptionDraft, summary: "A payment has been authorised but not captured for over 24 hours. Check it with the provider." });
  }
  return failStartedPayment(ctx.db, p.id, "stale_timeout", now, async (tx, orderId) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { orderNumber: true, totalCents: true, currency: true, customer: { select: { email: true } } } });
    if (!order) return;
    await raiseException(tx, exceptionDraft);
    const mail = paymentFailedEmail({ orderNumber: order.orderNumber, totalCents: order.totalCents, currency: order.currency }, siteUrl);
    await enqueueEmail(tx, { template: "payment_failed", to: order.customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `payment-failed:${p.id}`, orderId }, now);
  });
}
