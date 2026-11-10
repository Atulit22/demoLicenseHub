// Customer support: tickets, their messages, and refund requests raised through them.
//
//   customer: open a ticket (optionally about one of their orders), reply, close; ask for a refund of a paid order (or one line of it).
//   staff:    reply (or add an internal note the customer never sees), change the status, decide a refund request.
//
// Ownership: every customer read and write is scoped by customerId in the query itself; someone else's ticket is "not found".
// A refund request is a request, never a refund: approving one runs the existing refund ledger (repositories/refunds.ts), which enforces
// the refundable amount, the revealed-key policy and provider confirmation. At most one refund request per order is pending at a time
// (a partial unique index in the database, migration 20261114000000_support).

import { randomBytes } from "node:crypto";
import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation, Prisma } from "../db/prisma";
import { paged, skipTake, type Paged, type PageRequest } from "../admin/paging";
import { AdminRuleError } from "../admin/rules";
import { appendAudit, type AuditActor } from "./adminAudit";
import { enqueueEmail } from "./emailOutbox";
import { supportReplyEmail, refundRequestDecidedEmail } from "../mail/templates";

export const TICKET_CATEGORIES = ["order", "licence_key", "refund", "billing", "account", "other"] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const REFUND_REASONS = ["key_not_working", "wrong_product", "duplicate_purchase", "not_delivered", "changed_mind", "other"] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];
export type TicketStatus = "open" | "answered" | "closed";

const PAID = ["paid", "partially_refunded"] as const;

/** SUP-7K3QXMD2: short, unguessable enough, no 0/O/1/I/L. */
export function ticketNumber(random: (n: number) => Uint8Array = randomBytes): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return `SUP-${Array.from(random(8), (b) => alphabet[b % alphabet.length]).join("")}`;
}

// ---------- shapes ----------

export interface TicketSummary {
  id: string;
  number: string;
  subject: string;
  category: TicketCategory;
  status: TicketStatus;
  order: { id: string; orderNumber: string } | null;
  refundRequest: { status: string } | null;
  /** Set when the ticket is a report that a licence key does not work (repositories/licenceReports.ts). */
  licenceReport: { status: string } | null;
  lastActivityAt: Date;
  createdAt: Date;
}

export interface TicketMessageView {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  internal: boolean;
  createdAt: Date;
}

export interface RefundRequestView {
  id: string;
  status: "pending" | "approved" | "declined" | "withdrawn";
  reason: RefundReason;
  orderItem: { id: string; productName: string; totalCents: number } | null;
  decisionNote: string | null;
  decidedAt: Date | null;
  refund: { id: string; status: string; amountCents: number; currency: string } | null;
  createdAt: Date;
}

export interface TicketDetail extends TicketSummary {
  messages: TicketMessageView[];
  refundRequestDetail: RefundRequestView | null;
}

const summarySelect = {
  id: true, number: true, subject: true, category: true, status: true, lastActivityAt: true, createdAt: true,
  order: { select: { id: true, orderNumber: true } },
  refundRequest: { select: { status: true } },
  licenceReport: { select: { status: true } },
} satisfies Prisma.SupportTicketSelect;

const refundSelect = {
  id: true, status: true, reason: true, decisionNote: true, decidedAt: true, createdAt: true,
  orderItem: { select: { id: true, productName: true, totalCents: true } },
  refund: { select: { id: true, status: true, amountCents: true, currency: true } },
} satisfies Prisma.RefundRequestSelect;

type SummaryRow = Prisma.SupportTicketGetPayload<{ select: typeof summarySelect }>;
const toSummary = (r: SummaryRow): TicketSummary => ({ ...r, category: r.category as TicketCategory, status: r.status as TicketStatus });

// ---------- customer ----------

export type OpenTicketInput = {
  customerId: string;
  subject: string;
  category: TicketCategory;
  orderId: string | null;
  message: string;
  refund: { orderItemId: string | null; reason: RefundReason } | null;
  now: Date;
};

export type OpenTicketOutcome =
  | { ok: true; ticket: TicketSummary }
  | { ok: false; code: "order_not_found" | "order_not_refundable" | "item_not_found" | "refund_already_requested" | "order_required" };

export async function openTicket(client: PrismaClient, input: OpenTicketInput): Promise<OpenTicketOutcome> {
  if (input.refund && !input.orderId) return { ok: false, code: "order_required" };
  try {
    return await inTransaction(client, async (tx): Promise<OpenTicketOutcome> => {
      let order: { id: string; paymentStatus: string; items: { id: string }[] } | null = null;
      if (input.orderId) {
        order = await tx.order.findFirst({ where: { id: input.orderId, customerId: input.customerId }, select: { id: true, paymentStatus: true, items: { select: { id: true } } } });
        if (!order) return { ok: false, code: "order_not_found" };
      }
      if (input.refund && order) {
        if (!(PAID as readonly string[]).includes(order.paymentStatus)) return { ok: false, code: "order_not_refundable" };
        if (input.refund.orderItemId && !order.items.some((i) => i.id === input.refund!.orderItemId)) return { ok: false, code: "item_not_found" };
        if (await tx.refundRequest.findFirst({ where: { orderId: order.id, status: "pending" }, select: { id: true } })) return { ok: false, code: "refund_already_requested" };
      }
      const customer = await tx.customer.findUniqueOrThrow({ where: { id: input.customerId }, select: { name: true, email: true } });
      const ticket = await tx.supportTicket.create({
        data: {
          number: ticketNumber(), customerId: input.customerId, orderId: order?.id ?? null, subject: input.subject, category: input.refund ? "refund" : input.category,
          status: "open", lastActivityAt: input.now, createdAt: input.now,
          messages: { create: { author: "customer", authorName: customer.name || customer.email, body: input.message, internal: false, createdAt: input.now } },
          ...(input.refund && order ? { refundRequest: { create: { orderId: order.id, orderItemId: input.refund.orderItemId, customerId: input.customerId, reason: input.refund.reason, status: "pending", createdAt: input.now } } } : {}),
        },
        select: summarySelect,
      });
      return { ok: true, ticket: toSummary(ticket) };
    });
  } catch (e) {
    // the partial unique index settles a race between two refund requests for the same order
    if (isUniqueViolation(e, "orderId")) return { ok: false, code: "refund_already_requested" };
    throw e;
  }
}

export async function listTicketsForCustomer(db: Db, customerId: string): Promise<TicketSummary[]> {
  const rows = await db.supportTicket.findMany({ where: { customerId }, orderBy: [{ lastActivityAt: "desc" }, { id: "asc" }], take: 100, select: summarySelect });
  return rows.map(toSummary);
}

async function detail(db: Db, where: Prisma.SupportTicketWhereInput, opts: { includeInternal: boolean }): Promise<TicketDetail | null> {
  const row = await db.supportTicket.findFirst({
    where,
    select: {
      ...summarySelect,
      messages: { where: opts.includeInternal ? {} : { internal: false }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 500, select: { id: true, author: true, authorName: true, body: true, internal: true, createdAt: true } },
      refundRequest: { select: refundSelect },
    },
  });
  if (!row) return null;
  return {
    ...toSummary(row),
    refundRequest: row.refundRequest ? { status: row.refundRequest.status } : null,
    messages: row.messages.map((m) => ({ ...m, author: m.author as "customer" | "staff" })),
    refundRequestDetail: row.refundRequest ? { ...row.refundRequest, status: row.refundRequest.status as RefundRequestView["status"], reason: row.refundRequest.reason as RefundReason } : null,
  };
}

export const getTicketForCustomer = (db: Db, customerId: string, id: string) => detail(db, { id, customerId }, { includeInternal: false });

export type ReplyOutcome = { ok: true } | { ok: false; code: "not_found" | "closed" };

export async function customerReply(client: PrismaClient, input: { customerId: string; ticketId: string; body: string; now: Date }): Promise<ReplyOutcome> {
  return inTransaction(client, async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { id: input.ticketId, customerId: input.customerId }, select: { id: true, status: true, customer: { select: { name: true, email: true } } } });
    if (!t) return { ok: false, code: "not_found" } as const;
    if (t.status === "closed") return { ok: false, code: "closed" } as const;
    await tx.supportMessage.create({ data: { ticketId: t.id, author: "customer", authorName: t.customer.name || t.customer.email, body: input.body, internal: false, createdAt: input.now } });
    await tx.supportTicket.update({ where: { id: t.id }, data: { status: "open", lastActivityAt: input.now } });
    return { ok: true } as const;
  });
}

export async function customerClose(client: PrismaClient, input: { customerId: string; ticketId: string; now: Date }): Promise<boolean> {
  const out = await client.supportTicket.updateMany({ where: { id: input.ticketId, customerId: input.customerId, status: { not: "closed" } }, data: { status: "closed", lastActivityAt: input.now } });
  if (out.count) {
    await client.refundRequest.updateMany({ where: { ticketId: input.ticketId, status: "pending" }, data: { status: "withdrawn", decidedAt: input.now } });
    // A customer who closes their own report withdraws it: an administrator can no longer act on it, and the key can be reported again.
    await client.licenceReport.updateMany({ where: { ticketId: input.ticketId, status: "open" }, data: { status: "withdrawn" } });
  }
  return out.count > 0 || (await client.supportTicket.count({ where: { id: input.ticketId, customerId: input.customerId } })) > 0;
}

// ---------- staff ----------

export interface AdminTicketRow extends TicketSummary {
  customer: { id: string; email: string; name: string | null };
  messageCount: number;
}

export async function listTicketsForAdmin(db: Db, f: { q?: string; status?: TicketStatus; category?: TicketCategory; refund?: "pending" }, page: PageRequest): Promise<Paged<AdminTicketRow>> {
  const and: Prisma.SupportTicketWhereInput[] = [];
  if (f.status) and.push({ status: f.status });
  if (f.category) and.push({ category: f.category });
  if (f.refund) and.push({ refundRequest: { status: "pending" } });
  if (f.q) and.push({ OR: [{ number: { contains: f.q.toUpperCase() } }, { subject: { contains: f.q, mode: "insensitive" } }, { customer: { email: { contains: f.q, mode: "insensitive" } } }, { order: { orderNumber: { contains: f.q.toUpperCase() } } }] });
  const where: Prisma.SupportTicketWhereInput = and.length ? { AND: and } : {};
  const [rows, total] = await Promise.all([
    db.supportTicket.findMany({ where, orderBy: [{ lastActivityAt: "desc" }, { id: "asc" }], ...skipTake(page), select: { ...summarySelect, customer: { select: { id: true, email: true, name: true } }, _count: { select: { messages: true } } } }),
    db.supportTicket.count({ where }),
  ]);
  return paged(rows.map((r) => ({ ...toSummary(r), customer: r.customer, messageCount: r._count.messages })), total, page);
}

export async function getTicketForAdmin(db: Db, id: string) {
  const d = await detail(db, { id }, { includeInternal: true });
  if (!d) return null;
  const extra = await db.supportTicket.findUniqueOrThrow({ where: { id }, select: { customer: { select: { id: true, email: true, name: true } }, order: { select: { id: true, orderNumber: true, totalCents: true, currency: true, paymentStatus: true, status: true, payments: { where: { status: { in: ["paid", "partially_refunded"] } }, select: { id: true }, take: 1 } } } } });
  return { ...d, customer: extra.customer, orderInfo: extra.order ? { ...extra.order, paidPaymentId: extra.order.payments[0]?.id ?? null, payments: undefined } : null };
}

export async function countOpenTickets(db: Db): Promise<{ open: number; pendingRefunds: number; openLicenceReports: number }> {
  const [open, pendingRefunds, openLicenceReports] = await Promise.all([db.supportTicket.count({ where: { status: "open" } }), db.refundRequest.count({ where: { status: "pending" } }), db.licenceReport.count({ where: { status: "open" } })]);
  return { open, pendingRefunds, openLicenceReports };
}

export async function staffReply(client: PrismaClient, actor: AuditActor, input: { ticketId: string; body: string; internal: boolean; status?: TicketStatus; siteUrl: string | null; now: Date }): Promise<{ id: string }> {
  return inTransaction(client, async (tx) => {
    const t = await tx.supportTicket.findUnique({ where: { id: input.ticketId }, select: { id: true, number: true, subject: true, status: true, customer: { select: { email: true } } } });
    if (!t) throw new AdminRuleError("not_found", "The ticket was not found.");
    await tx.supportMessage.create({ data: { ticketId: t.id, author: "staff", authorName: "LicenseHub support", adminId: actor.adminId, body: input.body, internal: input.internal, createdAt: input.now } });
    const status = input.status ?? (input.internal ? t.status : "answered");
    await tx.supportTicket.update({ where: { id: t.id }, data: { status, lastActivityAt: input.internal ? undefined : input.now } });
    await appendAudit(tx, actor, { action: "support.reply", entityType: "SupportTicket", entityId: t.id, metadata: { number: t.number, internal: input.internal, status, length: input.body.length } });
    if (!input.internal) {
      const mail = supportReplyEmail({ number: t.number, subject: t.subject }, input.siteUrl);
      await enqueueEmail(tx, { template: "support_reply", to: t.customer.email, subject: mail.subject, text: mail.text, html: mail.html }, input.now);
    }
    return { id: t.id };
  });
}

export async function setTicketStatus(client: PrismaClient, actor: AuditActor, input: { ticketId: string; status: TicketStatus; now: Date }): Promise<{ id: string; changed: boolean }> {
  return inTransaction(client, async (tx) => {
    const t = await tx.supportTicket.findUnique({ where: { id: input.ticketId }, select: { id: true, number: true, status: true } });
    if (!t) throw new AdminRuleError("not_found", "The ticket was not found.");
    if (t.status === input.status) return { id: t.id, changed: false };
    await tx.supportTicket.update({ where: { id: t.id }, data: { status: input.status } });
    await appendAudit(tx, actor, { action: "support.status", entityType: "SupportTicket", entityId: t.id, metadata: { number: t.number, from: t.status, to: input.status } });
    return { id: t.id, changed: true };
  });
}

/**
 * Records the decision on a refund request. "approve" links the refund the caller has ALREADY requested through the refund ledger (so all
 * of its rules applied); "decline" needs a note the customer will read. Either way a staff message goes on the ticket and the customer is
 * emailed. The request row is locked, so two administrators deciding at once cannot both win.
 */
export async function decideRefundRequest(client: PrismaClient, actor: AuditActor, input: { ticketId: string; decision: "approve" | "decline"; note: string; refundId: string | null; siteUrl: string | null; now: Date }): Promise<{ id: string; status: string }> {
  return inTransaction(client, async (tx) => {
    const rr = await tx.refundRequest.findUnique({ where: { ticketId: input.ticketId }, select: { id: true } });
    if (!rr) throw new AdminRuleError("not_found", "This ticket has no refund request.");
    await tx.$queryRaw`SELECT id FROM "RefundRequest" WHERE id = ${rr.id} FOR UPDATE`;
    const cur = await tx.refundRequest.findUniqueOrThrow({ where: { id: rr.id }, select: { status: true, order: { select: { orderNumber: true } }, ticket: { select: { id: true, number: true, customer: { select: { email: true } } } } } });
    if (cur.status !== "pending") throw new AdminRuleError("conflict", `This refund request was already ${cur.status}.`);
    const status = input.decision === "approve" ? "approved" : "declined";
    await tx.refundRequest.update({ where: { id: rr.id }, data: { status, decisionNote: input.note, decidedAt: input.now, decidedByEmail: actor.adminEmail, refundId: input.refundId } });
    await tx.supportMessage.create({ data: { ticketId: cur.ticket.id, author: "staff", authorName: "LicenseHub support", adminId: actor.adminId, body: input.note, internal: false, createdAt: input.now } });
    await tx.supportTicket.update({ where: { id: cur.ticket.id }, data: { status: "answered", lastActivityAt: input.now } });
    await appendAudit(tx, actor, { action: "refund_request.decide", entityType: "RefundRequest", entityId: rr.id, metadata: { ticket: cur.ticket.number, orderNumber: cur.order.orderNumber, decision: status, refundId: input.refundId } });
    const mail = refundRequestDecidedEmail({ number: cur.ticket.number, orderNumber: cur.order.orderNumber, approved: status === "approved", note: input.note }, input.siteUrl);
    await enqueueEmail(tx, { template: "refund_request_decided", to: cur.ticket.customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `refund-request-decided:${rr.id}` }, input.now);
    return { id: rr.id, status };
  });
}
