// Refunds and disputes at the payment provider that LicenseHub did not make: detection, an operator record, and a refund hold.
//
// WHAT THIS DOES NOT DO (a separate, owner-approved policy is needed first): it never revokes or restocks a licence, never changes an
// order or payment status, never writes a refund-ledger row for money it did not move, and never tells a customer anything. A case is
// information plus one control: while it is open and holds the payment, LicenseHub refuses to create or send refunds for that payment.
//
//   notice     a VERIFIED provider event (signature checked by the adapter) says a refund / dispute exists. The event body is only used for the
//              object's id: the object is read back from the provider's own API (resolveActivity), so what is recorded is the provider's
//              current answer, in whatever order events arrived.
//   match      the provider's payment intent is traced to the checkout(s) it belongs to, and a checkout id is looked up among OUR payments
//              (provider + stored reference). The payment is accepted only when the checkout's amount and currency equal the payment's and
//              the refund/dispute currency agrees. Metadata is never a pointer. Nothing found = not ours (a shared Stripe account); anything
//              inconsistent or ambiguous = recorded as UNRESOLVED with no payment attached and no hold (we will not guess).
//   classify   a refund the ledger already holds (provider refund id, or its own id with the same amount) is known and silent. Otherwise
//              it is "external_refund", or "unresolved_refund" when a LicenseHub refund of that payment is in flight without a provider id
//              (it could be ours). A failed/cancelled refund nobody has recorded is ignored (no money moved).
//   record     ONE ProviderCase per provider object, updated in place. A later event updates status/deadline/amount but never closes a case.
//              Only an administrator resolves it (and thereby releases the hold). If a case was resolved and the provider status then
//              CHANGES, the case reopens and the hold returns.
//   alert      an OpsException and, only when OPS_ALERT_EMAIL is set, an outbox email, once per (case, provider status). "queued" is stored,
//              never "delivered": the outbox row is the only evidence of sending.
//
// Locking: when a payment is matched everything runs under that order's row lock, the same lock every refund request/execution takes, so a
// hold and a refund can never both be granted for the same payment at the same moment.

import { createHash } from "node:crypto";
import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { PaymentProviderError, type PaymentProvider, type ProviderActivityEvent, type ResolvedActivity } from "../commerce/payment";
import { committedCents, succeededCents } from "../commerce/refund";
import { providerCaseAlertEmail } from "../mail/templates";
import { skipTake, paged, type Paged, type PageRequest } from "../admin/paging";
import { log } from "../logger";
import { appendAudit, type AuditActor } from "./adminAudit";
import { enqueueEmail } from "./emailOutbox";
import { raiseException } from "./opsExceptions";
import { lockOrder } from "./orders";

type Found = Extract<ResolvedActivity, { found: true }>;

const digest = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 40);
const money = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`;
const systemActor = (provider: string, eventId: string): AuditActor => ({ adminId: "system", adminEmail: `provider:${provider}`, correlationId: eventId.slice(0, 100) });

export const CASE_ALERT_TEMPLATE = "provider_case_alert";
const caseAlertKeyPrefix = (caseId: string, providerStatus: string) => `provider-case:${caseId}:${providerStatus}:`;

// ---------- the hold (read by the refund code, under the order lock) ----------

export interface ActiveHold {
  id: string;
  kind: string;
  providerObjectId: string;
}

/** The open case that currently forbids refunds for this payment, if any. Call it inside the order-locked transaction that would grant the refund. */
export const activeHold = (db: Db, paymentId: string): Promise<ActiveHold | null> => db.providerCase.findFirst({ where: { paymentId, holdsPayment: true, status: "open" }, select: { id: true, kind: true, providerObjectId: true }, orderBy: { createdAt: "asc" } });

// ---------- matching ----------

type Match =
  | { kind: "payment"; payment: { id: string; orderId: string; amountCents: number; currency: string; status: string } }
  | { kind: "none" }
  | { kind: "unresolved"; reason: string; candidatePaymentIds: string[] };

async function matchPayment(db: Db, provider: string, a: Found): Promise<Match> {
  if (a.checkouts.length === 0) return { kind: "none" };
  const payments = await db.payment.findMany({ where: { provider, providerPaymentId: { in: a.checkouts.map((c) => c.providerPaymentId) } }, select: { id: true, orderId: true, amountCents: true, currency: true, status: true, providerPaymentId: true } });
  if (payments.length === 0) return { kind: "none" };
  const verified: typeof payments = [];
  const problems: string[] = [];
  for (const p of payments) {
    const c = a.checkouts.find((x) => x.providerPaymentId === p.providerPaymentId)!;
    if (c.paymentIntentId === null || c.paymentIntentId !== a.paymentIntentId) problems.push("the checkout does not name this payment intent");
    else if (c.amountCents !== p.amountCents || c.currency !== p.currency) problems.push("the checkout's amount or currency differs from the LicenseHub payment");
    else if (a.currency !== p.currency) problems.push("the refund/dispute currency differs from the payment's");
    else if (a.kind === "refund" && a.amountCents > p.amountCents) problems.push("the refund is larger than the payment");
    else verified.push(p);
  }
  if (verified.length === 1 && problems.length === 0) return { kind: "payment", payment: verified[0] };
  if (verified.length + problems.length > 1 && verified.length > 0) return { kind: "unresolved", reason: "more than one LicenseHub payment is linked to this provider payment", candidatePaymentIds: payments.map((p) => p.id) };
  return { kind: "unresolved", reason: problems[0] ?? "no LicenseHub payment could be verified", candidatePaymentIds: payments.map((p) => p.id) };
}

// ---------- processing a notice ----------

export interface ActivityOptions {
  /** Operator mailboxes (OPS_ALERT_EMAIL). Empty = nobody is emailed; the case, the hold and the exception still exist. */
  alertEmails: readonly string[];
  siteUrl: string | null;
}

export type ActivityOutcome =
  | { outcome: "ignored"; reason: "not_found_at_provider" | "mode_mismatch" | "not_ours" | "known_refund" | "no_money_moved" }
  | { outcome: "stale"; caseId: string }
  | { outcome: "recorded"; caseId: string; created: boolean; changed: boolean; reopened: boolean; matched: boolean; classification: string; notification: "queued" | "not_configured" | "none" };

/**
 * Handles one verified refund/dispute notice. Returns only after the outcome is durable. It THROWS (so the caller answers a retryable error and
 * the provider redelivers) when the provider cannot be read or the database write fails; it never acknowledges something it did not record.
 */
export async function processProviderActivity(client: PrismaClient, provider: PaymentProvider, event: ProviderActivityEvent, now: Date, opts: ActivityOptions): Promise<ActivityOutcome> {
  const kind = event.type === "refund.activity" ? "refund" : "dispute";
  let resolved: ResolvedActivity;
  try {
    // A provider that cannot read its own refunds and disputes back can never prove a match: the notice is not acknowledged.
    if (!provider.resolveActivity) throw new PaymentProviderError("not_done", "lookup_unsupported", "This payment provider cannot look up refunds or disputes");
    resolved = await provider.resolveActivity({ kind, objectId: event.objectId, livemode: event.livemode });
  } catch (e) {
    // Visible even if the provider's retries run out before the lookup works again. Best effort: the answer to the provider stays "retry".
    const reason = e instanceof PaymentProviderError ? e.reason : e instanceof Error ? e.name : "unknown";
    log("error", "provider.activity.lookup_failed", { provider: provider.key, kind, reason });
    await raiseException(client, {
      type: "provider_activity_lookup_failed",
      severity: "warning",
      summary: `The payment provider reported a ${kind} (${event.objectId.slice(0, 40)}) but LicenseHub could not read it back from the provider (${reason}). The provider will retry the notice (live mode: for up to three days). If this stays open, look at this payment's refunds and disputes in the provider's Dashboard by hand, and check that the API key may read refunds, disputes, charges and checkout sessions (docs/PAYMENTS-STRIPE.md).`,
      detail: { provider: provider.key.slice(0, 40), kind, objectId: event.objectId.slice(0, 60), eventId: event.id.slice(0, 80), reason },
      dedupeKey: `provider_activity_lookup:${digest(`${provider.key}:${event.id}`)}`,
    }).catch(() => undefined);
    throw e;
  }
  if (!resolved.found) {
    if (resolved.reason === "mode_mismatch") {
      log("error", "provider.activity.mode_mismatch", { provider: provider.key, kind });
      await raiseException(client, {
        type: "provider_mode_mismatch",
        severity: "warning",
        summary: "A verified provider notice came from the other mode (live vs test) than the API key LicenseHub uses. Nothing was recorded. The webhook endpoint and the API key must belong to the same mode (docs/PAYMENTS-STRIPE.md).",
        detail: { provider: provider.key.slice(0, 40), kind },
        dedupeKey: `provider_mode_mismatch:${provider.key.slice(0, 40)}`,
      }).catch(() => undefined);
      return { outcome: "ignored", reason: "mode_mismatch" };
    }
    log("info", "provider.activity.not_found", { provider: provider.key, kind });
    return { outcome: "ignored", reason: "not_found_at_provider" };
  }

  if (resolved.kind === "refund") {
    // A refund LicenseHub already has in its ledger is normal activity, not an alert. The marker in the provider's metadata only helps to RECOGNISE
    // a ledger row (same id, same amount and currency); it is never what ties an event to a payment.
    const known = await client.refund.findFirst({
      where: { OR: [{ providerRefundId: resolved.objectId }, ...(resolved.licensehubRefundId ? [{ id: resolved.licensehubRefundId, amountCents: resolved.amountCents, currency: resolved.currency }] : [])] },
      select: { id: true },
    });
    if (known) return { outcome: "ignored", reason: "known_refund" };
  }

  const match = await matchPayment(client, provider.key, resolved);
  if (match.kind === "none") {
    // The provider links this object to no payment of ours (another application on a shared account, or a payment not made by checkout).
    log("info", "provider.activity.not_ours", { provider: provider.key, kind });
    return { outcome: "ignored", reason: "not_ours" };
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await persist(client, provider.key, event, resolved, match, now, opts);
    } catch (e) {
      // Two deliveries of the same object raced to create the case (only possible when no payment lock serialised them): the second now finds it.
      if (attempt === 0 && isUniqueViolation(e)) continue;
      throw e;
    }
  }
}

async function persist(client: PrismaClient, provider: string, event: ProviderActivityEvent, a: Found, match: Match, now: Date, opts: ActivityOptions): Promise<ActivityOutcome> {
  return inTransaction(client, async (tx): Promise<ActivityOutcome> => {
    const payment = match.kind === "payment" ? match.payment : null;
    if (payment) await lockOrder(tx, payment.orderId);
    const existing = await tx.providerCase.findUnique({ where: { provider_kind_providerObjectId: { provider, kind: a.kind, providerObjectId: a.objectId } } });

    if (!existing && a.kind === "refund" && (a.status === "failed" || a.status === "canceled")) return { outcome: "ignored", reason: "no_money_moved" };
    if (existing && existing.observedAt.getTime() > now.getTime()) return { outcome: "stale", caseId: existing.id }; // an older read never overwrites a newer one

    // What LicenseHub's own ledger says for this payment right now: the operator's starting point for a manual reconciliation. Facts only.
    const ledger = payment ? await tx.refund.findMany({ where: { paymentId: payment.id }, select: { status: true, amountCents: true, providerRefundId: true } }) : [];
    const inFlight = payment && a.kind === "refund" ? ledger.some((r) => r.providerRefundId === null && (r.status === "requested" || r.status === "processing")) || (await tx.refund.count({ where: { paymentId: payment.id, providerRefundId: null, status: "failed", providerStatus: "unknown" } })) > 0 : false;
    const classification = a.kind === "dispute" ? (payment ? "dispute" : "unresolved_dispute") : payment && !inFlight ? "external_refund" : "unresolved_refund";
    // How many times an administrator's resolution was undone by a later change: part of every alert's key, so a reopened case is alerted again
    // even when the status it reopened with was announced before.
    const reopenedBefore = Number((existing?.detail as { reopens?: unknown } | null | undefined)?.reopens ?? 0) || 0;
    const detail: Record<string, unknown> = {
      providerEventType: event.providerEventType,
      reopens: reopenedBefore,
      ...(payment ? { paymentAmountCents: payment.amountCents, localPaymentStatus: payment.status, ledgerSucceededCents: succeededCents(ledger), ledgerCommittedCents: committedCents(ledger), ledgerRefunds: ledger.length, localRefundInFlightWithoutProviderId: inFlight } : {}),
      ...(match.kind === "unresolved" ? { unresolvedReason: match.reason, candidatePaymentIds: match.candidatePaymentIds.slice(0, 5) } : {}),
    };
    const fields = {
      providerChargeId: a.chargeId,
      providerIntentId: a.paymentIntentId,
      amountCents: a.amountCents,
      currency: a.currency,
      providerStatus: a.status,
      reason: a.reason,
      dueBy: a.dueBy,
      observedAt: now,
      lastEventId: event.id.slice(0, 120),
    };

    let row;
    let created = false;
    let reopened = false;
    let statusChanged = false;
    let attached = false;
    if (!existing) {
      created = true;
      row = await tx.providerCase.create({ data: { provider, kind: a.kind, providerObjectId: a.objectId, classification, status: "open", paymentId: payment?.id ?? null, orderId: payment?.orderId ?? null, holdsPayment: payment !== null, detail: detail as Prisma.InputJsonObject, ...fields } });
    } else {
      statusChanged = existing.providerStatus !== a.status;
      reopened = existing.status === "resolved" && existing.resolvedProviderStatus !== a.status;
      attached = existing.paymentId === null && payment !== null;
      if (existing.paymentId && payment && existing.paymentId !== payment.id) {
        log("error", "provider.activity.match_conflict", { caseId: existing.id }); // never move a case to another payment
        detail.matchConflict = true;
      }
      if (reopened) detail.reopens = reopenedBefore + 1;
      row = await tx.providerCase.update({
        where: { id: existing.id },
        data: {
          ...fields,
          detail: detail as Prisma.InputJsonObject,
          // A case is never closed by an event. It is reopened only when the provider's status moved on after an administrator resolved it.
          ...(reopened ? { status: "open", resolvedAt: null, resolvedBy: null, resolutionNote: null, resolvedProviderStatus: null } : {}),
          ...(attached ? { paymentId: payment!.id, orderId: payment!.orderId, holdsPayment: true, classification } : {}),
          ...(reopened && existing.holdsPayment ? { holdsPayment: true } : {}),
        },
      });
    }

    const changed = created || statusChanged || reopened || attached;
    let notification: "queued" | "not_configured" | "none" = "none";
    if (changed) {
      await appendAudit(tx, systemActor(provider, event.id), {
        action: created ? "provider_case.open" : reopened ? "provider_case.reopen" : "provider_case.update",
        entityType: "ProviderCase",
        entityId: row.id,
        metadata: { kind: a.kind, classification: row.classification, providerObjectId: a.objectId, providerStatus: a.status, amountCents: a.amountCents, currency: a.currency, paymentId: row.paymentId, holdsPayment: row.holdsPayment, previousStatus: existing?.providerStatus ?? null },
      });
      const order = row.orderId ? await tx.order.findUnique({ where: { id: row.orderId }, select: { orderNumber: true } }) : null;
      const label = row.classification === "dispute" || row.classification === "unresolved_dispute" ? "dispute" : "refund";
      await raiseException(tx, {
        type: `provider_${label}_${row.classification === "external_refund" ? "external" : row.classification.startsWith("unresolved") ? "unresolved" : "open"}`,
        severity: "critical",
        summary: summaryOf(row.classification, a, order?.orderNumber ?? null, row.holdsPayment),
        orderId: row.orderId,
        paymentId: row.paymentId,
        detail: { caseId: row.id, providerObjectId: a.objectId, providerStatus: a.status, amountCents: a.amountCents, currency: a.currency, ...(a.dueBy ? { dueBy: a.dueBy.toISOString() } : {}) },
        dedupeKey: `provider_case:${row.id}:${a.status}:${detail.reopens}`,
      });
      if (opts.alertEmails.length === 0) notification = "not_configured";
      else {
        const mail = providerCaseAlertEmail({ kind: a.kind, classification: row.classification, providerObjectId: a.objectId, providerStatus: a.status, amountCents: a.amountCents, currency: a.currency, dueBy: a.dueBy, orderNumber: order?.orderNumber ?? null, holdsPayment: row.holdsPayment, change: reopened ? "reopened" : created ? "new" : "update" }, opts.siteUrl);
        for (const to of opts.alertEmails) await enqueueEmail(tx, { template: CASE_ALERT_TEMPLATE, to, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `${caseAlertKeyPrefix(row.id, a.status)}${detail.reopens}:${digest(to).slice(0, 8)}`, orderId: row.orderId }, now);
        notification = "queued";
      }
      await tx.providerCase.update({ where: { id: row.id }, data: { notification }, select: { id: true } });
    }
    return { outcome: "recorded", caseId: row.id, created, changed, reopened, matched: row.paymentId !== null, classification: row.classification, notification };
  });
}

function summaryOf(classification: string, a: Found, orderNumber: string | null, holds: boolean): string {
  const where = orderNumber ? ` on order ${orderNumber}` : "";
  const hold = holds ? " Refunds on this payment are on HOLD until an administrator releases it (Admin > Exceptions > Provider cases)." : " No payment could be proven, so no refund hold was placed: check the payment at the provider.";
  const safe = "LicenseHub changed no order, licence or refund record.";
  switch (classification) {
    case "external_refund":
      return `Stripe reports a refund made outside LicenseHub (${a.objectId}, ${a.status}, ${money(a.amountCents, a.currency)})${where}. It is NOT in LicenseHub's refund ledger. ${safe}${hold} Compare this payment's refunds at Stripe with the order's refund ledger before releasing.`;
    case "unresolved_refund":
      return `Stripe reports a refund (${a.objectId}, ${a.status}, ${money(a.amountCents, a.currency)})${where} that LicenseHub cannot classify: it may be one LicenseHub has in flight, or one made outside it. ${safe}${hold}`;
    case "dispute":
      return `Stripe reports a dispute (${a.objectId}, status ${a.status}, ${money(a.amountCents, a.currency)})${where}${a.dueBy ? `; evidence is due ${a.dueBy.toISOString().slice(0, 10)}` : ""}. Stripe withdraws the amount while it is open, and LicenseHub does not respond to disputes. ${safe}${hold}`;
    default:
      return `Stripe reports a dispute (${a.objectId}, status ${a.status}, ${money(a.amountCents, a.currency)}) that could not be tied to one LicenseHub payment${a.dueBy ? `; evidence is due ${a.dueBy.toISOString().slice(0, 10)}` : ""}. ${safe}${hold}`;
  }
}

// ---------- the operator's release ----------

export interface CaseRow {
  id: string;
  kind: string;
  classification: string;
  status: "open" | "resolved";
  paymentId: string | null;
  orderId: string | null;
  providerObjectId: string;
  providerStatus: string;
  amountCents: number;
  currency: string;
  dueBy: Date | null;
  holdsPayment: boolean;
}

export type ReleaseOutcome = { ok: true; already: boolean; case: CaseRow } | { ok: false; code: "not_found" };

const caseSelect = { id: true, kind: true, classification: true, status: true, paymentId: true, orderId: true, providerObjectId: true, providerStatus: true, amountCents: true, currency: true, dueBy: true, holdsPayment: true } as const;

/**
 * An administrator ends the case: it is resolved, the payment's refund hold (if any) ends, the case's open exceptions close, and the actor and
 * reason are audited, all in one transaction under the order lock. It does not touch the order, licences or the refund ledger. A repeat is
 * harmless. If the provider's status later changes, the case reopens (processProviderActivity).
 */
export async function releaseProviderCase(client: PrismaClient, actor: AuditActor, id: string, note: string, now: Date): Promise<ReleaseOutcome> {
  const first = await client.providerCase.findUnique({ where: { id }, select: { orderId: true } });
  if (!first) return { ok: false, code: "not_found" };
  return inTransaction(client, async (tx): Promise<ReleaseOutcome> => {
    if (first.orderId) await lockOrder(tx, first.orderId);
    const cur = await tx.providerCase.findUnique({ where: { id }, select: { ...caseSelect, detail: true } });
    if (!cur) return { ok: false, code: "not_found" };
    if (cur.status === "resolved") return { ok: true, already: true, case: cur };
    const who = `admin:${actor.adminId}`;
    const done = await tx.providerCase.update({ where: { id }, data: { status: "resolved", resolvedAt: now, resolvedBy: who, resolutionNote: note.slice(0, 200), resolvedProviderStatus: cur.providerStatus }, select: caseSelect });
    await tx.opsException.updateMany({ where: { dedupeKey: { startsWith: `provider_case:${id}:` }, status: "open" }, data: { status: "resolved", resolvedAt: now, resolvedBy: who, resolutionNote: `case released: ${note}`.slice(0, 300) } });
    await appendAudit(tx, actor, { action: "provider_case.release", entityType: "ProviderCase", entityId: id, metadata: { kind: cur.kind, classification: cur.classification, providerObjectId: cur.providerObjectId, providerStatus: cur.providerStatus, amountCents: cur.amountCents, currency: cur.currency, paymentId: cur.paymentId, orderId: cur.orderId, heldPayment: cur.holdsPayment, note } });
    return { ok: true, already: false, case: done };
  });
}

// ---------- the operator's list ----------

export type CaseDelivery = "none" | "not_configured" | "queued" | "sent" | "failed";

export interface CaseView extends CaseRow {
  orderNumber: string | null;
  /** The hold is in force right now. */
  holdActive: boolean;
  providerChargeId: string | null;
  reason: string | null;
  observedAt: Date;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  detail: unknown;
  /** What happened to the email for the CURRENT provider status. "sent" = handed to the mail provider, not read; "queued" = still waiting; "failed" = gave up. */
  delivery: CaseDelivery;
}

export async function listProviderCases(db: Db, f: { status?: "open" | "resolved" }, page: PageRequest): Promise<Paged<CaseView>> {
  const where = f.status ? { status: f.status } : {};
  const [rows, total] = await Promise.all([
    db.providerCase.findMany({ where, orderBy: [{ status: "asc" }, { createdAt: "desc" }, { id: "desc" }], ...skipTake(page) }),
    db.providerCase.count({ where }),
  ]);
  const orderIds = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => x !== null))];
  const orders = orderIds.length ? await db.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true } }) : [];
  const mails = rows.length ? await db.emailOutbox.findMany({ where: { OR: rows.map((r) => ({ dedupeKey: { startsWith: caseAlertKeyPrefix(r.id, r.providerStatus) } })) }, select: { dedupeKey: true, status: true } }) : [];
  const items = rows.map((r): CaseView => {
    const own = mails.filter((m) => m.dedupeKey?.startsWith(caseAlertKeyPrefix(r.id, r.providerStatus)));
    const delivery: CaseDelivery = own.length === 0 ? (r.notification === "not_configured" ? "not_configured" : "none") : own.some((m) => m.status === "dead") ? "failed" : own.every((m) => m.status === "sent") ? "sent" : "queued";
    return {
      id: r.id, kind: r.kind, classification: r.classification, status: r.status, paymentId: r.paymentId, orderId: r.orderId, providerObjectId: r.providerObjectId, providerStatus: r.providerStatus, amountCents: r.amountCents, currency: r.currency, dueBy: r.dueBy, holdsPayment: r.holdsPayment,
      orderNumber: orders.find((o) => o.id === r.orderId)?.orderNumber ?? null,
      holdActive: r.holdsPayment && r.status === "open",
      providerChargeId: r.providerChargeId, reason: r.reason, observedAt: r.observedAt, createdAt: r.createdAt, resolvedAt: r.resolvedAt, resolvedBy: r.resolvedBy, resolutionNote: r.resolutionNote, detail: r.detail, delivery,
    };
  });
  return paged(items, total, page);
}
