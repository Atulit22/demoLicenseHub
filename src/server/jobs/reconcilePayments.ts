// Payment reconciliation, for every provider (Stripe and PayPal alike). For each recently active payment it asks the PROVIDER recorded on
// that payment what it holds now and compares it with Tresbizz's own records:
//
//   status       Tresbizz says paid / refunded, provider says not paid            -> critical  payment_reconciliation_mismatch
//                Tresbizz says failed, provider says paid                          -> settled through the normal event path (a LATE CAPTURE:
//                                                                                     recorded, refund requested, exception raised), exactly as
//                                                                                     the stale-payment job does
//   amount       the provider's amount or currency differs from the payment         -> critical  payment_reconciliation_mismatch
//   refunds      the provider's refunded total differs from the refund ledger's
//                succeeded total (a refund made at the provider, a lost webhook)    -> warning   payment_refund_mismatch
//   transaction  the provider's transaction id (payment intent / capture) is not
//                stored yet                                                        -> stored (it identifies the money in the provider's reports)
//
// Read-only towards the provider. It never refunds, captures or changes an order by itself, except the late-capture path above, which is
// the same rule a webhook applies. Exceptions are raised once per (payment, finding) and close themselves when a later run agrees again.

import { loadConfig } from "../commerce/config";
import { log } from "../logger";
import { settleProviderEvent } from "../repositories/payments";
import { raiseException, resolveBySystem } from "../repositories/opsExceptions";
import type { JobContext, JobSummary } from "./index";

/** Payments changed within this window are checked on every run. */
export const RECONCILE_WINDOW_MS = 7 * 24 * 3_600_000;
/** At most this many payments per run (most recently changed first); a larger backlog is covered by later runs. */
export const RECONCILE_BATCH = 200;

const SETTLED = new Set(["paid", "partially_refunded", "refunded"]);

export async function reconcilePayments(ctx: JobContext): Promise<JobSummary> {
  const now = ctx.now();
  const config = loadConfig(ctx.env);
  const providerOf = (key: string) => (ctx.providerFor ? ctx.providerFor(key) : ctx.payments);
  const rows = await ctx.db.payment.findMany({
    // Recently started (application clock, like every other timestamp the shop writes), recently refunded, or recently changed in any way.
    where: (() => {
      const since = new Date(now.getTime() - RECONCILE_WINDOW_MS);
      return { providerPaymentId: { not: null }, status: { in: ["paid" as const, "partially_refunded" as const, "refunded" as const, "failed" as const] }, OR: [{ createdAt: { gte: since } }, { refunds: { some: { createdAt: { gte: since } } } }, { updatedAt: { gte: since } }] };
    })(),
    orderBy: { updatedAt: "desc" },
    take: RECONCILE_BATCH,
    select: { id: true, orderId: true, provider: true, providerPaymentId: true, providerTransactionId: true, amountCents: true, currency: true, status: true, refunds: { where: { status: { in: ["succeeded", "processing"] } }, select: { amountCents: true, status: true } } },
  });
  const out = { checked: 0, matched: 0, mismatched: 0, refundMismatched: 0, lateCaptures: 0, transactionIdsStored: 0, providerErrors: 0, skipped: 0 };

  for (const p of rows) {
    const provider = providerOf(p.provider);
    if (provider.key !== p.provider || !p.providerPaymentId) {
      out.skipped++; // this deployment no longer holds credentials for that provider: nothing can be asked
      continue;
    }
    out.checked++;
    let summary: { status: string; amountCents: number; currency: string; transactionId?: string | null; refundedCents?: number };
    try {
      summary = provider.paymentSummary ? await provider.paymentSummary(p.providerPaymentId) : await provider.retrievePayment(p.providerPaymentId);
    } catch (e) {
      out.providerErrors++;
      log("warn", "payment.reconcile.provider_error", { paymentId: p.id, provider: p.provider, error: e instanceof Error ? e.name : "unknown" });
      continue;
    }
    const localSettled = SETTLED.has(p.status);
    const mismatchKey = `payment_reconciliation_mismatch:${p.id}`;
    const refundKey = `payment_refund_mismatch:${p.id}`;

    // Money the provider holds for a payment Tresbizz had closed: the event path decides (late capture -> refund requested + exception).
    if (p.status === "failed" && summary.status === "paid") {
      const settled = await settleProviderEvent(ctx.db, p.provider, { id: `evt_reconcile_${p.id}_payment.paid`, type: "payment.paid", providerPaymentId: p.providerPaymentId, amountCents: summary.amountCents, currency: summary.currency, ...(summary.transactionId ? { transactionId: summary.transactionId } : {}) }, now, { provider, siteUrl: config.siteUrl });
      if (settled.outcome === "late_capture") out.lateCaptures++;
      continue;
    }

    const problems: string[] = [];
    if (localSettled && summary.status !== "paid") problems.push(`Tresbizz records this payment as ${p.status}, the provider reports it as ${summary.status}`);
    if (localSettled && (summary.amountCents !== p.amountCents || summary.currency !== p.currency)) problems.push("the provider's amount or currency differs from the payment");
    if (problems.length) {
      out.mismatched++;
      await raiseException(ctx.db, {
        type: "payment_reconciliation_mismatch",
        severity: "critical",
        summary: `Reconciliation with ${p.provider}: ${problems.join("; ")}. Nothing was changed. Compare the payment at the provider with this order before refunding or re-delivering anything (docs/PAYMENTS-RECONCILIATION.md).`,
        orderId: p.orderId,
        paymentId: p.id,
        detail: { provider: p.provider, localStatus: p.status, providerStatus: summary.status, localAmountCents: p.amountCents, providerAmountCents: summary.amountCents, localCurrency: p.currency, providerCurrency: summary.currency },
        dedupeKey: mismatchKey,
      }).catch((e: unknown) => log("error", "payment.reconcile.exception_failed", { error: e instanceof Error ? e.name : "unknown" }));
      continue;
    }
    await resolveBySystem(ctx.db, mismatchKey, "a later reconciliation run found the provider and Tresbizz in agreement", now).catch(() => undefined);

    if (localSettled && typeof summary.refundedCents === "number") {
      const ledger = p.refunds.filter((r) => r.status === "succeeded").reduce((sum, r) => sum + r.amountCents, 0);
      const inFlight = p.refunds.filter((r) => r.status === "processing").reduce((sum, r) => sum + r.amountCents, 0);
      // A refund the provider has completed but whose confirmation has not arrived yet is not a discrepancy: it is in flight.
      const explainedByInFlight = summary.refundedCents > ledger && summary.refundedCents <= ledger + inFlight;
      if (summary.refundedCents !== ledger && !explainedByInFlight) {
        out.refundMismatched++;
        await raiseException(ctx.db, {
          type: "payment_refund_mismatch",
          severity: "warning",
          summary: `Reconciliation with ${p.provider}: the provider reports ${summary.refundedCents} (minor units) refunded on this payment, the refund ledger ${ledger}. ${summary.refundedCents > ledger ? "A refund may have been made at the provider directly (see Provider cases), or a refund confirmation was lost." : "A refund the ledger counts as succeeded is not refunded at the provider."} Nothing was changed.`,
          orderId: p.orderId,
          paymentId: p.id,
          detail: { provider: p.provider, providerRefundedCents: summary.refundedCents, ledgerRefundedCents: ledger, currency: p.currency },
          dedupeKey: refundKey,
        }).catch((e: unknown) => log("error", "payment.reconcile.exception_failed", { error: e instanceof Error ? e.name : "unknown" }));
        continue;
      }
    }

    if (localSettled) await resolveBySystem(ctx.db, refundKey, "a later reconciliation run found the provider's refunded total equal to the refund ledger", now).catch(() => undefined);

    if (localSettled && summary.transactionId && !p.providerTransactionId && /^[A-Za-z0-9_-]{3,100}$/.test(summary.transactionId)) {
      const stored = await ctx.db.payment.updateMany({ where: { id: p.id, providerTransactionId: null }, data: { providerTransactionId: summary.transactionId } });
      out.transactionIdsStored += stored.count;
    }
    out.matched++;
  }
  return out;
}
