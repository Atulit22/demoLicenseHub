// Defective licence keys: a customer reports a key they were shown that does not work, an administrator decides.
//
//   report    customer, through a support ticket (category licence_key, one LicenceReport per ticket). Only the owner of the order can report,
//             only a key they have been SHOWN (status delivered: they cannot judge a key they never revealed), only a live one (not revoked,
//             not invalid), and only one open report per key (partial unique index). A report changes no key: it is a request.
//   decide    an administrator (licences:manage), one transaction under the order's row lock, audited:
//               replace      the reported key becomes status `invalid` (it never returns to the pool and is never resold: a key that was
//                            shown to a customer may have been used; the supplier's terms decide anything else) and its assignment gets
//                            revokedAt. MANUAL FULFILMENT: the system NEVER picks the replacement. The administrator must name the exact
//                            inventory entry (`replacementInventoryId`); it is locked and must be a DIFFERENT, in-stock, unexpired key of the SAME
//                            product (LicenceAssignment.inventoryId is unique, so no key is ever assigned twice), assigned to the same order line
//                            through licences.ts assignChosenReplacementInTransaction with assignedBy = the administrator. It stays `assigned`
//                            until the customer reveals it. No key named, or an unusable one = nothing at all changes and the administrator is told.
//               invalidate   the same without a replacement: the key is withdrawn, the line holds no live key. A refund of that line is then
//                            not blocked by the revealed-key rule, which only concerns live delivered keys. The refund itself still goes
//                            through the refund ledger and its own permission.
//               decline      nothing about the key changes; the customer is told why.
//             The customer reads the outcome on the ticket and by email. No email, message or log line ever contains a key.
//
// Not decided here (owner decisions, docs/SUPPORT.md): whether a replacement is the default over a refund, how many replacements one line
// may have, claiming a credit or replacement from the supplier, and what to do while a payment dispute is open (a replacement is refused
// while the payment's refunds are on hold, the conservative choice, until the owner decides).

import { LicenceError } from "../commerce/licence";
import { inTransaction, isUniqueViolation, type Db, type PrismaClient } from "../db/prisma";
import { assertLicenceTransition } from "../commerce/status";
import { AdminRuleError } from "../admin/rules";
import { supportReplyEmail } from "../mail/templates";
import { appendAudit, type AuditActor } from "./adminAudit";
import { enqueueEmail } from "./emailOutbox";
import { recordFulfilmentEvents } from "./fulfilmentEvents";
import { lockOrder } from "./orders";
import { activeHold } from "./providerCases";
import { assignChosenReplacementInTransaction } from "./licences";
import { ticketNumber } from "./support";

/** The orders in which a customer no longer holds licences (the same list the customer's licence view uses). */
const NOT_HELD = ["refunded", "cancelled", "failed"] as const;

export type ReportDecision = "replace" | "invalidate" | "decline";

// ---------- customer ----------

export type OpenReportOutcome =
  | { ok: true; ticket: { id: string; number: string }; reportId: string }
  | { ok: false; code: "not_found" | "not_delivered" | "not_reportable" | "already_reported" };

export async function openLicenceReport(client: PrismaClient, input: { customerId: string; orderId: string; assignmentId: string; description: string; now: Date }): Promise<OpenReportOutcome> {
  const first = await client.licenceAssignment.findFirst({ where: { id: input.assignmentId, orderItem: { orderId: input.orderId, order: { customerId: input.customerId } } }, select: { id: true } });
  if (!first) return { ok: false, code: "not_found" };
  try {
    return await inTransaction(client, async (tx): Promise<OpenReportOutcome> => {
      await lockOrder(tx, input.orderId);
      const a = await tx.licenceAssignment.findFirst({
        where: { id: input.assignmentId, orderItem: { orderId: input.orderId, order: { customerId: input.customerId } } },
        select: { id: true, revokedAt: true, inventory: { select: { status: true, expiresAt: true } }, orderItem: { select: { productName: true, variantLabel: true, order: { select: { status: true, customer: { select: { name: true, email: true } } } } } } },
      });
      if (!a) return { ok: false, code: "not_found" };
      if (a.revokedAt !== null || a.orderItem.order.status === "refunded" || (NOT_HELD as readonly string[]).includes(a.orderItem.order.status)) return { ok: false, code: "not_reportable" };
      // A key never shown cannot be reported as faulty, EXCEPT one the customer is blocked from showing because its supplier-confirmed term ended first
      // (customerLicences.ts): that is the one way for them to reach support about it, and an administrator then replaces or withdraws it (audited).
      const blockedByExpiry = a.inventory.status === "assigned" && a.inventory.expiresAt !== null && a.inventory.expiresAt <= input.now;
      if (a.inventory.status === "assigned" && !blockedByExpiry) return { ok: false, code: "not_delivered" };
      if (a.inventory.status !== "delivered" && !blockedByExpiry) return { ok: false, code: "not_reportable" };
      if (await tx.licenceReport.findFirst({ where: { assignmentId: a.id, status: "open" }, select: { id: true } })) return { ok: false, code: "already_reported" };
      const who = a.orderItem.order.customer;
      const ticket = await tx.supportTicket.create({
        data: {
          number: ticketNumber(), customerId: input.customerId, orderId: input.orderId, subject: `Licence key problem: ${a.orderItem.productName}`.slice(0, 150), category: "licence_key", status: "open", lastActivityAt: input.now, createdAt: input.now,
          messages: { create: { author: "customer", authorName: who.name || who.email, body: input.description, internal: false, createdAt: input.now } },
          licenceReport: { create: { orderId: input.orderId, assignmentId: a.id, customerId: input.customerId, status: "open", createdAt: input.now } },
        },
        select: { id: true, number: true, licenceReport: { select: { id: true } } },
      });
      return { ok: true, ticket: { id: ticket.id, number: ticket.number }, reportId: ticket.licenceReport!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, code: "already_reported" }; // the partial unique index settled a race
    throw e;
  }
}

// ---------- admin ----------

export type DecideRefusal = "not_found" | "already_decided" | "key_not_live" | "order_not_active" | "replacement_not_chosen" | "replacement_not_usable" | "payment_on_hold";
export type DecideOutcome = { ok: true; status: "replaced" | "invalidated" | "declined"; replacementAssignmentId: string | null } | { ok: false; code: DecideRefusal };

class ChosenKeyRefused extends Error {}

export async function decideLicenceReport(client: PrismaClient, actor: AuditActor, input: { reportId: string; decision: ReportDecision; note: string; replacementInventoryId: string | null; siteUrl: string | null; now: Date }): Promise<DecideOutcome> {
  const first = await client.licenceReport.findUnique({ where: { id: input.reportId }, select: { orderId: true } });
  if (!first) return { ok: false, code: "not_found" };
  try {
    return await inTransaction(client, async (tx): Promise<DecideOutcome> => {
      await lockOrder(tx, first.orderId);
      const r = await tx.licenceReport.findUniqueOrThrow({
        where: { id: input.reportId },
        select: {
          id: true, status: true, orderId: true, assignmentId: true, ticket: { select: { id: true, number: true, subject: true, customer: { select: { email: true } } } },
          assignment: { select: { id: true, orderItemId: true, revokedAt: true, inventory: { select: { id: true, status: true, variantId: true } }, orderItem: { select: { productName: true, order: { select: { status: true, orderNumber: true } } } } } },
        },
      });
      if (r.status !== "open") return { ok: false, code: "already_decided" };
      const a = r.assignment;
      const live = a.revokedAt === null && (a.inventory.status === "assigned" || a.inventory.status === "delivered");
      if (input.decision !== "decline") {
        if (!live) return { ok: false, code: "key_not_live" };
        if ((NOT_HELD as readonly string[]).includes(a.orderItem.order.status)) return { ok: false, code: "order_not_active" };
      }
      let replacementAssignmentId: string | null = null;
      let newInventoryId: string | null = null;
      if (input.decision === "replace") {
        const payment = await tx.payment.findFirst({ where: { orderId: r.orderId, status: { in: ["paid", "partially_refunded"] } }, select: { id: true }, orderBy: { createdAt: "asc" } });
        if (payment && (await activeHold(tx, payment.id))) return { ok: false, code: "payment_on_hold" };
        // MANUAL FULFILMENT: the system never picks a replacement. The staff member names the exact key; it is validated and locked below.
        // The reported key is still live here, so it can never be chosen as its own replacement (it is neither in stock nor a lapsed hold).
        if (!input.replacementInventoryId) return { ok: false, code: "replacement_not_chosen" };
        newInventoryId = input.replacementInventoryId;
      }
      if (input.decision !== "decline") {
        assertLicenceTransition(a.inventory.status, "invalid");
        await tx.licenceInventory.update({ where: { id: a.inventory.id }, data: { status: "invalid", reservedUntil: null } });
        await tx.licenceAssignment.update({ where: { id: a.id }, data: { revokedAt: input.now } });
        await recordFulfilmentEvents(tx, [{ orderId: r.orderId, orderItemId: a.orderItemId, type: "licence_revoked", actor: `admin:${actor.adminId}`, detail: { reason: "reported defective", quantity: 1, licenceIds: [a.inventory.id] } }]);
      }
      if (newInventoryId) {
        // The ONLY assignment made here is of the key staff chose, through the one sanctioned primitive (assignedBy records who). A key that is not
        // usable (other product, not in stock, expired, reserved for another buyer, unknown) refuses the whole decision: the rollback leaves the reported key as it was.
        try {
          replacementAssignmentId = await assignChosenReplacementInTransaction(tx, { id: a.orderItemId, variantId: a.inventory.variantId }, newInventoryId, input.now, `admin:${actor.adminId}`);
        } catch (e) {
          if (e instanceof LicenceError && e.code === "invalid_choice") throw new ChosenKeyRefused();
          throw e;
        }
      }
      const status = input.decision === "replace" ? "replaced" : input.decision === "invalidate" ? "invalidated" : "declined";
      await tx.licenceReport.update({ where: { id: r.id }, data: { status, decisionNote: input.note, decidedByEmail: actor.adminEmail, decidedAt: input.now, replacementAssignmentId } });
      await tx.supportMessage.create({ data: { ticketId: r.ticket.id, author: "staff", authorName: "Tresbizz support", adminId: actor.adminId, body: customerText(status, r.assignment.orderItem.productName, input.note), internal: false, createdAt: input.now } });
      await tx.supportTicket.update({ where: { id: r.ticket.id }, data: { status: "answered", lastActivityAt: input.now } });
      await appendAudit(tx, actor, { action: "licence_report.decide", entityType: "LicenceReport", entityId: r.id, metadata: { ticket: r.ticket.number, orderNumber: a.orderItem.order.orderNumber, decision: status, note: input.note, reportedLicenceId: a.inventory.id, replacementLicenceId: newInventoryId, replacementAssignmentId } });
      const mail = supportReplyEmail({ number: r.ticket.number, subject: r.ticket.subject }, input.siteUrl);
      await enqueueEmail(tx, { template: "support_reply", to: r.ticket.customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `licence-report-decided:${r.id}`, orderId: r.orderId }, input.now);
      return { ok: true, status, replacementAssignmentId };
    });
  } catch (e) {
    if (e instanceof ChosenKeyRefused) return { ok: false, code: "replacement_not_usable" };
    if (isUniqueViolation(e)) throw new AdminRuleError("conflict", "That key or report changed while you were deciding. Reload and look again.");
    throw e;
  }
}

/** What the customer reads on the ticket. It names the product and the outcome, never a key. */
function customerText(status: "replaced" | "invalidated" | "declined", product: string, note: string): string {
  switch (status) {
    case "replaced":
      return `We have replaced the licence key for ${product}. Open this order in your account and choose "Show licence key" to see the new one. The previous key has been withdrawn: please do not use it any more.\n\n${note}`;
    case "invalidated":
      return `We have withdrawn the licence key for ${product} because it does not work.\n\n${note}`;
    case "declined":
      return `We looked at your report about the licence key for ${product}.\n\n${note}`;
  }
}

// ---------- views ----------

export interface LicenceReportView {
  id: string;
  status: "open" | "replaced" | "invalidated" | "declined" | "withdrawn";
  createdAt: Date;
  decisionNote: string | null;
  decidedAt: Date | null;
  decidedByEmail: string | null;
  /** The reported key's row id and where it came from, so a supplier claim can be made. Never the key, its ciphertext or its fingerprint. */
  licence: { id: string; status: string; supplier: string | null; batch: { id: string; purchaseReference: string | null; sourceName: string | null } | null };
  productName: string;
  /** The reported key's line can still be given a different key of the same product right now. */
  replacementAvailable: boolean;
  /** The keys a staff member may CHOOSE as the replacement (same product, in stock, not expired; at most 100). Ids only, never a key. Nothing is picked for them. */
  replacementCandidates: { id: string; supplier: string | null; addedAt: string; expiresAt: string | null }[];
  replacementAssignmentId: string | null;
}

export async function getLicenceReportForTicket(db: Db, ticketId: string): Promise<LicenceReportView | null> {
  const r = await db.licenceReport.findUnique({
    where: { ticketId },
    select: {
      id: true, status: true, createdAt: true, decisionNote: true, decidedAt: true, decidedByEmail: true, replacementAssignmentId: true,
      assignment: { select: { orderItem: { select: { productName: true } }, inventory: { select: { id: true, status: true, variantId: true, supplier: { select: { name: true } }, batch: { select: { id: true, purchaseReference: true, sourceName: true } } } } } },
    },
  });
  if (!r) return null;
  const inv = r.assignment.inventory;
  const rows = r.status === "open"
    ? await db.licenceInventory.findMany({ where: { variantId: inv.variantId, status: "available", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, select: { id: true, createdAt: true, expiresAt: true, supplier: { select: { name: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 100 })
    : [];
  const replacementCandidates = rows.map((k) => ({ id: k.id, supplier: k.supplier?.name ?? null, addedAt: k.createdAt.toISOString(), expiresAt: k.expiresAt?.toISOString() ?? null }));
  const replacementAvailable = replacementCandidates.length > 0;
  return {
    id: r.id, status: r.status as LicenceReportView["status"], createdAt: r.createdAt, decisionNote: r.decisionNote, decidedAt: r.decidedAt, decidedByEmail: r.decidedByEmail,
    licence: { id: inv.id, status: inv.status, supplier: inv.supplier?.name ?? null, batch: inv.batch },
    productName: r.assignment.orderItem.productName, replacementAvailable, replacementCandidates, replacementAssignmentId: r.replacementAssignmentId,
  };
}
