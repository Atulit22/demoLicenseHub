// Business settings (one row) and invoices.
//
// Invoices: one per paid order, issued in the SAME transaction that records the payment as paid (payments.ts), numbered from a per-year
// counter incremented with an atomic upsert. The counter row stays locked until that transaction commits, so numbers are gap-free and
// never repeat even under concurrent payments. The seller block is a copy of the settings at that moment; the database refuses any change
// to an issued invoice. Orders paid before invoices existed get theirs on first download (issueInvoice), numbered at that time.

import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation, Prisma } from "../db/prisma";
import { diffFields } from "../admin/audit";
import { fail, isRecord, ok, unknownKeys, type Result } from "../commerce/validation";
import { appendAudit, type AuditActor } from "./adminAudit";
import { DEFAULT_EXPIRY_WARNING_DAYS, isValidWarningDays, MAX_EXPIRY_WARNING_DAYS, MIN_EXPIRY_WARNING_DAYS } from "../../lib/expiryWindow";

export interface BusinessSettingsView {
  legalName: string | null;
  tradingName: string | null;
  address: string | null;
  registrationNo: string | null;
  vatId: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
  invoicePrefix: string;
  invoiceFooter: string | null;
  lowStockThreshold: number;
  /** Days before a recorded licence expiry at which unsold stock is flagged to the operators. */
  expiryWarningDays: number;
  updatedAt: Date | null;
}

const EMPTY: BusinessSettingsView = { legalName: null, tradingName: null, address: null, registrationNo: null, vatId: null, supportEmail: null, supportPhone: null, invoicePrefix: "INV", invoiceFooter: null, lowStockThreshold: 10, expiryWarningDays: DEFAULT_EXPIRY_WARNING_DAYS, updatedAt: null };
const FIELDS = ["legalName", "tradingName", "address", "registrationNo", "vatId", "supportEmail", "supportPhone", "invoicePrefix", "invoiceFooter", "lowStockThreshold", "expiryWarningDays"] as const;

export async function getBusinessSettings(db: Db): Promise<BusinessSettingsView> {
  const row = await db.businessSettings.findUnique({ where: { id: "default" } });
  if (!row) return EMPTY;
  const { id: _id, ...rest } = row; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest;
}

/** What is still missing before invoices identify the seller properly. Shown on the settings and configuration screens. */
export const missingSellerDetails = (s: BusinessSettingsView): string[] =>
  [!s.legalName && "legal name", !s.address && "address", !s.supportEmail && "support email"].filter((x): x is string => Boolean(x));

const NO_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseSettingsPatch(body: unknown): Result<Partial<Omit<BusinessSettingsView, "updatedAt">>> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, [...FIELDS]);
  const out: Record<string, unknown> = {};
  const textField = (k: string, max: number, multiline = false) => {
    const v = body[k];
    if (v === undefined) return;
    if (v === null || v === "") return void (out[k] = null);
    if (typeof v !== "string" || v.length > max || (!multiline && /[\r\n]/.test(v)) || NO_CONTROL.test(v.replace(/[\r\n]/g, ""))) return void errors.push(`${k} must be text of at most ${max} characters`);
    out[k] = v.trim() || null;
  };
  textField("legalName", 200);
  textField("tradingName", 200);
  textField("address", 500, true);
  textField("registrationNo", 100);
  textField("vatId", 50);
  textField("supportPhone", 50);
  textField("invoiceFooter", 1000, true);
  if (body.supportEmail !== undefined) {
    if (body.supportEmail === null || body.supportEmail === "") out.supportEmail = null;
    else if (typeof body.supportEmail !== "string" || body.supportEmail.length > 254 || !EMAIL_RE.test(body.supportEmail.trim())) errors.push("supportEmail must be an email address");
    else out.supportEmail = body.supportEmail.trim().toLowerCase();
  }
  if (body.invoicePrefix !== undefined) {
    if (typeof body.invoicePrefix !== "string" || !/^[A-Z0-9-]{1,12}$/.test(body.invoicePrefix)) errors.push("invoicePrefix must be 1 to 12 capital letters, digits or -");
    else out.invoicePrefix = body.invoicePrefix;
  }
  if (body.lowStockThreshold !== undefined) {
    if (typeof body.lowStockThreshold !== "number" || !Number.isInteger(body.lowStockThreshold) || body.lowStockThreshold < 0 || body.lowStockThreshold > 10_000) errors.push("lowStockThreshold must be a whole number from 0 to 10000");
    else out.lowStockThreshold = body.lowStockThreshold;
  }
  if (body.expiryWarningDays !== undefined) {
    if (!isValidWarningDays(body.expiryWarningDays)) errors.push(`expiryWarningDays must be a whole number of days from ${MIN_EXPIRY_WARNING_DAYS} to ${MAX_EXPIRY_WARNING_DAYS}`);
    else out.expiryWarningDays = body.expiryWarningDays;
  }
  if (!errors.length && Object.keys(out).length === 0) errors.push("nothing to change");
  return errors.length ? fail(...errors) : ok(out);
}

export function updateBusinessSettings(client: PrismaClient, actor: AuditActor, patch: Partial<Omit<BusinessSettingsView, "updatedAt">>) {
  return inTransaction(client, async (tx) => {
    const cur = await getBusinessSettings(tx);
    const diff = diffFields(cur as unknown as Record<string, unknown>, patch as Record<string, unknown>, Object.keys(patch));
    if (Object.keys(diff).length === 0) return { changed: false };
    await tx.businessSettings.upsert({ where: { id: "default" }, create: { id: "default", ...patch }, update: patch });
    await appendAudit(tx, actor, { action: "settings.update", entityType: "BusinessSettings", entityId: "default", metadata: { changes: diff } });
    return { changed: true };
  });
}

// ---------- invoices ----------

export interface SellerSnapshot {
  legalName: string | null;
  tradingName: string | null;
  address: string | null;
  registrationNo: string | null;
  vatId: string | null;
  supportEmail: string | null;
  invoiceFooter: string | null;
}

const INVOICEABLE = ["paid", "partially_refunded", "refunded"] as const;

/** Inside the caller's transaction (which holds the order lock): issues the order's invoice if it has none. Returns its number. */
export async function issueInvoiceInTx(tx: Prisma.TransactionClient, orderId: string, now: Date): Promise<string> {
  const existing = await tx.invoice.findUnique({ where: { orderId }, select: { number: true } });
  if (existing) return existing.number;
  const s = await getBusinessSettings(tx);
  const year = now.getUTCFullYear();
  const [{ last }] = await tx.$queryRaw<{ last: number }[]>`INSERT INTO "InvoiceCounter" ("year", "last") VALUES (${year}, 1) ON CONFLICT ("year") DO UPDATE SET "last" = "InvoiceCounter"."last" + 1 RETURNING "last"`;
  const number = `${s.invoicePrefix}-${year}-${String(last).padStart(6, "0")}`;
  const seller: SellerSnapshot = { legalName: s.legalName, tradingName: s.tradingName, address: s.address, registrationNo: s.registrationNo, vatId: s.vatId, supportEmail: s.supportEmail, invoiceFooter: s.invoiceFooter };
  await tx.invoice.create({ data: { number, orderId, seller: seller as unknown as Prisma.InputJsonValue, issuedAt: now } });
  return number;
}

/** For an order paid before invoices existed: issues one now, under the order lock. Null when the order was never paid. */
export async function issueInvoice(client: PrismaClient, orderId: string, now: Date): Promise<string | null> {
  try {
    return await inTransaction(client, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
      const o = await tx.order.findUnique({ where: { id: orderId }, select: { paymentStatus: true } });
      if (!o || !(INVOICEABLE as readonly string[]).includes(o.paymentStatus)) return null;
      return issueInvoiceInTx(tx, orderId, now);
    });
  } catch (e) {
    if (isUniqueViolation(e, "orderId")) return (await client.invoice.findUnique({ where: { orderId }, select: { number: true } }))?.number ?? null;
    throw e;
  }
}

export interface InvoiceDocument {
  number: string;
  issuedAt: Date;
  seller: SellerSnapshot;
  order: {
    orderNumber: string;
    placedAt: Date | null;
    currency: string;
    subtotalCents: number;
    discountCents: number;
    couponCode: string | null;
    taxCents: number;
    totalCents: number;
    billingAddress: { name?: string; company?: string | null; line1?: string; line2?: string | null; city?: string; region?: string | null; postalCode?: string | null; countryCode?: string; vatId?: string | null };
    customerEmail: string;
    items: { productName: string; variantLabel: string | null; sku: string | null; quantity: number; unitPriceCents: number; discountCents: number; taxRateBps: number; taxCents: number; totalCents: number }[];
  };
  payments: { provider: string; amountCents: number; status: string; createdAt: Date }[];
  refunds: { amountCents: number; completedAt: Date | null }[];
}

/** The invoice for an order, issuing it first if the order is paid and has none. `customerId` scopes it to the owner (null = staff). */
export async function getInvoiceDocument(client: PrismaClient, orderId: string, customerId: string | null, now: Date): Promise<InvoiceDocument | null> {
  const owned = await client.order.findFirst({ where: { id: orderId, ...(customerId ? { customerId } : {}) }, select: { id: true } });
  if (!owned) return null;
  if (!(await issueInvoice(client, orderId, now))) return null;
  const inv = await client.invoice.findUniqueOrThrow({
    where: { orderId },
    select: {
      number: true, issuedAt: true, seller: true,
      order: {
        select: {
          orderNumber: true, placedAt: true, currency: true, subtotalCents: true, discountCents: true, couponCode: true, taxCents: true, totalCents: true, billingAddress: true,
          customer: { select: { email: true } },
          items: { select: { productName: true, variantLabel: true, sku: true, quantity: true, unitPriceCents: true, discountCents: true, taxRateBps: true, taxCents: true, totalCents: true }, orderBy: { id: "asc" } },
          payments: { where: { status: { in: ["paid", "partially_refunded", "refunded"] } }, select: { provider: true, amountCents: true, status: true, createdAt: true } },
          refunds: { where: { status: "succeeded" }, select: { amountCents: true, completedAt: true }, orderBy: { createdAt: "asc" } },
        },
      },
    },
  });
  const { customer, payments, refunds, billingAddress, ...order } = inv.order;
  return { number: inv.number, issuedAt: inv.issuedAt, seller: inv.seller as unknown as SellerSnapshot, order: { ...order, billingAddress: billingAddress as InvoiceDocument["order"]["billingAddress"], customerEmail: customer.email }, payments, refunds };
}
