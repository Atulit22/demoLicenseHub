// Read models for the commerce side of the admin (customers, orders, payments, licence inventory), the dashboard
// counts and the administrator accounts. Everything is bounded and paged on the server, and every select names its
// columns: a password hash, session token, reset or verification token, encrypted licence key or key fingerprint is
// not selectable through anything in this file. The only writes are the two account-level changes at the bottom
// (suspend / reinstate a customer, change an administrator's role or status), each with its audit record.

import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, Prisma } from "../db/prisma";
import { diffFields } from "../admin/audit";
import { paged, skipTake, type PageRequest, type Paged, type SortDir } from "../admin/paging";
import { AdminRuleError, checkAdminChange, checkCustomerStatus } from "../admin/rules";
import { permissionsOf } from "../auth/permissions";
import { orderSelect } from "./orders";
import { listRefundsForOrder } from "./refunds";
import { refundableCents } from "../commerce/refund";
import { appendAudit, type AuditActor } from "./adminAudit";

const notFound = (what: string) => new AdminRuleError("not_found", `${what} was not found.`);

// =============================== dashboard ===============================

export interface DashboardCounts {
  catalogue: { total: number; reference: number; commercial: number; active: number; unpriced: number; unavailable: number; pendingReview: number };
  supply: { suppliers: number; activeSuppliers: number; confirmedAgreements: number; mappings: number; mapped: number; unmapped: number };
  commerce: { openCarts: number; orders: number; pendingPayments: number; fulfilledOrders: number; payments: number };
  customers: { registered: number; suspended: number };
  licences: { total: number; available: number; reserved: number; assigned: number; delivered: number; invalid: number };
  admins: { active: number; disabled: number };
}

/** Counts only: every figure is a COUNT in the database. A fresh install reports zeros, honestly. */
export async function dashboardCounts(db: Db, now: Date = new Date()): Promise<DashboardCounts> {
  const pricedWhere: Prisma.VariantPriceWhereInput = { OR: [{ sellingPriceCents: { not: null }, priceBasis: "licensehub" }, { referencePriceCents: { not: null } }] };
  const [
    total, reference, active, unpriced, unavailable, pendingReview,
    suppliers, activeSuppliers, confirmedAgreements, mappings, mapped,
    openCarts, orders, pendingPayments, fulfilledOrders, payments,
    customers, suspended,
    licenceGroups,
    lapsedHolds,
    adminGroups,
  ] = await Promise.all([
    db.productVariant.count(),
    db.productVariant.count({ where: { origin: "reference" } }),
    db.productVariant.count({ where: { status: "active", origin: "commercial" } }),
    db.productVariant.count({ where: { NOT: { prices: { some: pricedWhere } } } }),
    db.productVariant.count({ where: { availability: { in: ["unavailable", "out_of_stock", "unknown"] } } }),
    db.productVariant.count({ where: { status: "pending_review" } }),
    db.supplier.count(),
    db.supplier.count({ where: { active: true } }),
    db.supplier.count({ where: { agreementConfirmed: true } }),
    db.supplierProduct.count(),
    db.supplierProduct.count({ where: { mappingStatus: "mapped" } }),
    db.cart.count({ where: { status: "open" } }),
    db.order.count(),
    db.payment.count({ where: { status: { in: ["pending", "authorized"] } } }),
    db.order.count({ where: { status: { in: ["fulfilled", "completed"] } } }),
    db.payment.count(),
    db.customer.count({ where: { status: { not: "deleted" } } }),
    db.customer.count({ where: { status: "suspended" } }),
    db.licenceInventory.groupBy({ by: ["status"], _count: { _all: true } }),
    // A hold whose time has run out is sellable again (the next buyer may take it), so the screens count it as available.
    db.licenceInventory.count({ where: { status: "reserved", reservedUntil: { lte: now } } }),
    db.adminUser.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const lic = Object.fromEntries(licenceGroups.map((g) => [g.status, g._count._all])) as Record<string, number | undefined>;
  const adm = Object.fromEntries(adminGroups.map((g) => [g.status, g._count._all])) as Record<string, number | undefined>;
  return {
    catalogue: { total, reference, commercial: total - reference, active, unpriced, unavailable, pendingReview },
    supply: { suppliers, activeSuppliers, confirmedAgreements, mappings, mapped, unmapped: mappings - mapped },
    commerce: { openCarts, orders, pendingPayments, fulfilledOrders, payments },
    customers: { registered: customers, suspended },
    licences: { total: licenceGroups.reduce((n, g) => n + g._count._all, 0), available: (lic.available ?? 0) + lapsedHolds, reserved: (lic.reserved ?? 0) - lapsedHolds, assigned: lic.assigned ?? 0, delivered: lic.delivered ?? 0, invalid: (lic.invalid ?? 0) + (lic.revoked ?? 0) },
    admins: { active: adm.active ?? 0, disabled: adm.disabled ?? 0 },
  };
}

/** Whether the database answers. Used by the configuration screen; reveals nothing about it. */
export async function pingDatabase(db: Db): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

// =============================== customers ===============================

export type CustomerStatus = "active" | "suspended" | "deleted";

export interface CustomerRow {
  id: string;
  email: string;
  name: string | null;
  status: CustomerStatus;
  emailVerified: boolean;
  createdAt: Date;
  lastActiveAt: Date | null;
  orderCount: number;
}

export async function listCustomers(db: Db, f: { q?: string; status?: CustomerStatus; verified?: boolean }, page: PageRequest, sort: "created" | "email", dir: SortDir): Promise<Paged<CustomerRow>> {
  const where: Prisma.CustomerWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.verified !== undefined ? { emailVerifiedAt: f.verified ? { not: null } : null } : {}),
    ...(f.q ? { OR: [{ email: { contains: f.q, mode: "insensitive" } }, { name: { contains: f.q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.customer.findMany({
      where, orderBy: [sort === "email" ? { email: dir } : { createdAt: dir }, { id: "asc" }], ...skipTake(page),
      select: { id: true, email: true, name: true, status: true, emailVerifiedAt: true, createdAt: true, _count: { select: { orders: true } } },
    }),
    db.customer.count({ where }),
  ]);
  const activity = rows.length ? await db.authSession.groupBy({ by: ["customerId"], where: { customerId: { in: rows.map((r) => r.id) } }, _max: { lastUsedAt: true } }) : [];
  const last = new Map(activity.map((a) => [a.customerId, a._max.lastUsedAt]));
  return paged(rows.map((r) => ({ id: r.id, email: r.email, name: r.name, status: r.status, emailVerified: r.emailVerifiedAt !== null, createdAt: r.createdAt, lastActiveAt: last.get(r.id) ?? null, orderCount: r._count.orders })), total, page);
}

export interface CustomerDetail extends CustomerRow {
  phone: string | null;
  countryCode: string | null;
  updatedAt: Date;
  cartCount: number;
  activeSessions: number;
  addresses: { id: string; kind: "billing" | "shipping"; isDefault: boolean; name: string; company: string | null; line1: string; line2: string | null; city: string; region: string | null; postalCode: string | null; countryCode: string; vatId: string | null }[];
  recentOrders: { id: string; orderNumber: string; status: string; currency: string; totalCents: number; createdAt: Date }[];
}

export async function getCustomerDetail(db: Db, id: string, now: Date): Promise<CustomerDetail | null> {
  const row = await db.customer.findUnique({
    where: { id },
    select: {
      id: true, email: true, name: true, phone: true, countryCode: true, status: true, emailVerifiedAt: true, createdAt: true, updatedAt: true,
      _count: { select: { orders: true, carts: true } },
      addresses: { select: { id: true, kind: true, isDefault: true, name: true, company: true, line1: true, line2: true, city: true, region: true, postalCode: true, countryCode: true, vatId: true }, orderBy: { createdAt: "asc" }, take: 20 },
      orders: { select: { id: true, orderNumber: true, status: true, currency: true, totalCents: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 10 },
    },
  });
  if (!row) return null;
  const [activity, activeSessions] = await Promise.all([
    db.authSession.aggregate({ where: { customerId: id }, _max: { lastUsedAt: true } }),
    db.authSession.count({ where: { customerId: id, revokedAt: null, expiresAt: { gt: now } } }),
  ]);
  return {
    id: row.id, email: row.email, name: row.name, status: row.status, emailVerified: row.emailVerifiedAt !== null, createdAt: row.createdAt, lastActiveAt: activity._max.lastUsedAt, orderCount: row._count.orders,
    phone: row.phone, countryCode: row.countryCode, updatedAt: row.updatedAt, cartCount: row._count.carts, activeSessions, addresses: row.addresses, recentOrders: row.orders,
  };
}

/** Suspends or reinstates an account. Suspending also ends the customer's live sessions. Never sets "deleted". */
export function setCustomerStatus(client: PrismaClient, actor: AuditActor, id: string, next: "active" | "suspended", now: Date) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.customer.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!cur) throw notFound("The customer");
    checkCustomerStatus(cur.status, next);
    await tx.customer.update({ where: { id }, data: { status: next }, select: { id: true } });
    let sessionsEnded = 0;
    if (next === "suspended") sessionsEnded = (await tx.authSession.updateMany({ where: { customerId: id, revokedAt: null }, data: { revokedAt: now } })).count;
    await appendAudit(tx, actor, { action: "customer.status", entityType: "Customer", entityId: id, metadata: { from: cur.status, to: next, sessionsEnded } });
    return { id, status: next };
  });
}

// =============================== orders ===============================

export interface OrderRow {
  id: string;
  orderNumber: string;
  customer: { id: string; email: string };
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  itemCount: number;
  createdAt: Date;
}

export interface OrderFilter {
  q?: string;
  status?: Prisma.OrderWhereInput["status"];
  paymentStatus?: Prisma.OrderWhereInput["paymentStatus"];
  fulfilmentStatus?: Prisma.OrderWhereInput["fulfilmentStatus"];
  customerId?: string;
}

export async function listOrders(db: Db, f: OrderFilter, page: PageRequest, sort: "created" | "total", dir: SortDir): Promise<Paged<OrderRow>> {
  const where: Prisma.OrderWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.paymentStatus ? { paymentStatus: f.paymentStatus } : {}),
    ...(f.fulfilmentStatus ? { fulfilmentStatus: f.fulfilmentStatus } : {}),
    ...(f.customerId ? { customerId: f.customerId } : {}),
    ...(f.q ? { OR: [{ orderNumber: { contains: f.q, mode: "insensitive" } }, { customer: { email: { contains: f.q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.order.findMany({
      where, orderBy: [sort === "total" ? { totalCents: dir } : { createdAt: dir }, { id: "asc" }], ...skipTake(page),
      select: { id: true, orderNumber: true, status: true, paymentStatus: true, fulfilmentStatus: true, currency: true, subtotalCents: true, taxCents: true, totalCents: true, createdAt: true, customer: { select: { id: true, email: true } }, _count: { select: { items: true } } },
    }),
    db.order.count({ where }),
  ]);
  return paged(rows.map(({ _count, ...r }) => ({ ...r, itemCount: _count.items })), total, page);
}

export interface OrderDetail {
  id: string;
  orderNumber: string;
  /** What the customer typed at checkout. */
  customerNote: string | null;
  /** Internal staff note, whether activation was required (null = not recorded), and who delivered it and when. Never a licence key. */
  fulfilmentNote: string | null;
  activationRequired: boolean | null;
  fulfilledAt: Date | null;
  fulfilledBy: string | null;
  customer: { id: string; email: string; name: string | null };
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  couponCode: string | null;
  taxCents: number;
  totalCents: number;
  taxBasis: string;
  billingAddress: unknown;
  shippingAddress: unknown;
  placedAt: Date | null;
  createdAt: Date;
  /** What the customer agreed to at checkout; null for an order placed before consent was recorded. The address is never returned, only whether one was recorded. */
  consent: { termsVersion: string | null; termsAcceptedAt: Date | null; withdrawalAckVersion: string | null; withdrawalAckAt: Date | null; ipRecorded: boolean } | null;
  items: { id: string; productName: string; variantLabel: string | null; publisherName: string; sku: string | null; productSnapshot: unknown; quantity: number; unitPriceCents: number; taxRateBps: number; taxCents: number; totalCents: number; licencesAssigned: number; licences: { assigned: number; delivered: number; revoked: number } }[];
  events: { fromStatus: string | null; toStatus: string; actor: string; reason: string | null; createdAt: Date }[];
  payments: { id: string; provider: string; providerPaymentId: string | null; providerTransactionId: string | null; amountCents: number; currency: string; status: string; failureCode: string | null; createdAt: Date }[];
  /** The refund ledger for this order, oldest first. */
  refunds: { id: string; paymentId: string; orderItemId: string | null; amountCents: number; currency: string; reason: string; status: string; actor: string; providerRefundId: string | null; failureCode: string | null; attempts: number; createdAt: Date; completedAt: Date | null }[];
  /** Derived, never stored: what each payment can still be refunded for. */
  refundable: { paymentId: string; paidCents: number; refundedCents: number; pendingCents: number; refundableCents: number }[];
}

/** The order exactly as it was sold: line items, prices, tax and addresses are the stored snapshot, never today's catalogue. */
export async function getOrderDetail(db: Db, id: string): Promise<OrderDetail | null> {
  const row = await db.order.findUnique({
    where: { id },
    select: {
      ...orderSelect,
      customer: { select: { id: true, email: true, name: true } },
      termsVersion: true, termsAcceptedAt: true, withdrawalAckVersion: true, withdrawalAckAt: true, consentIpHash: true,
      customerNote: true, fulfilmentNote: true, activationRequired: true, fulfilledAt: true, fulfilledBy: true,
      items: { select: { ...orderSelect.items.select, _count: { select: { assignments: true } } }, orderBy: { id: "asc" } },
      payments: { select: { id: true, provider: true, providerPaymentId: true, providerTransactionId: true, amountCents: true, currency: true, status: true, failureCode: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 50 },
    },
  });
  if (!row) return null;
  const [refunds, assignments] = await Promise.all([
    listRefundsForOrder(db, id),
    db.licenceAssignment.findMany({ where: { orderItem: { orderId: id } }, select: { orderItemId: true, revokedAt: true, inventory: { select: { status: true } } } }),
  ]);
  const licenceState = (itemId: string) => {
    const mine = assignments.filter((a) => a.orderItemId === itemId);
    return { assigned: mine.filter((a) => !a.revokedAt && a.inventory.status === "assigned").length, delivered: mine.filter((a) => !a.revokedAt && a.inventory.status === "delivered").length, revoked: mine.filter((a) => a.revokedAt).length };
  };
  return {
    id: row.id, orderNumber: row.orderNumber, customer: row.customer, status: row.status, paymentStatus: row.paymentStatus, fulfilmentStatus: row.fulfilmentStatus, currency: row.currency,
    subtotalCents: row.subtotalCents, discountCents: row.discountCents, couponCode: row.couponCode, taxCents: row.taxCents, totalCents: row.totalCents, taxBasis: row.taxBasis,
    billingAddress: row.billingAddress, shippingAddress: row.shippingAddress, placedAt: row.placedAt, createdAt: row.createdAt,
    customerNote: row.customerNote, fulfilmentNote: row.fulfilmentNote, activationRequired: row.activationRequired, fulfilledAt: row.fulfilledAt, fulfilledBy: row.fulfilledBy,
    consent: row.termsVersion || row.withdrawalAckVersion ? { termsVersion: row.termsVersion, termsAcceptedAt: row.termsAcceptedAt, withdrawalAckVersion: row.withdrawalAckVersion, withdrawalAckAt: row.withdrawalAckAt, ipRecorded: row.consentIpHash !== null } : null,
    items: row.items.map((i) => ({ id: i.id, productName: i.productName, variantLabel: i.variantLabel, publisherName: i.publisherName, sku: i.sku, productSnapshot: i.productSnapshot, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBps: i.taxRateBps, taxCents: i.taxCents, totalCents: i.totalCents, licencesAssigned: i._count.assignments, licences: licenceState(i.id) })),
    events: row.events, payments: row.payments,
    refunds: refunds.map((r) => ({ id: r.id, paymentId: r.paymentId, orderItemId: r.orderItemId, amountCents: r.amountCents, currency: r.currency, reason: r.reason, status: r.status, actor: r.actor, providerRefundId: r.providerRefundId, failureCode: r.failureCode, attempts: r.attempts, createdAt: r.createdAt, completedAt: r.completedAt })),
    refundable: row.payments.filter((p) => p.status === "paid" || p.status === "partially_refunded" || p.status === "refunded").map((p) => {
      const mine = refunds.filter((r) => r.paymentId === p.id);
      return { paymentId: p.id, paidCents: p.amountCents, refundedCents: mine.filter((r) => r.status === "succeeded").reduce((n, r) => n + r.amountCents, 0), pendingCents: mine.filter((r) => r.status === "requested" || r.status === "processing").reduce((n, r) => n + r.amountCents, 0), refundableCents: refundableCents(p.amountCents, mine) };
    }),
  };
}

// =============================== payments ===============================

export interface PaymentRow {
  id: string;
  order: { id: string; orderNumber: string };
  provider: string;
  providerPaymentId: string | null;
  /** Stripe payment intent / PayPal capture id: the id the provider's own reports and dashboard use for the money. */
  providerTransactionId: string | null;
  amountCents: number;
  currency: string;
  status: string;
  failureCode: string | null;
  createdAt: Date;
}

export async function listPayments(db: Db, f: { q?: string; status?: Prisma.PaymentWhereInput["status"]; provider?: string }, page: PageRequest, dir: SortDir): Promise<Paged<PaymentRow>> {
  const where: Prisma.PaymentWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.provider ? { provider: f.provider } : {}),
    ...(f.q ? { OR: [{ id: { contains: f.q } }, { providerPaymentId: { contains: f.q, mode: "insensitive" } }, { providerTransactionId: { contains: f.q, mode: "insensitive" } }, { order: { orderNumber: { contains: f.q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.payment.findMany({
      where, orderBy: [{ createdAt: dir }, { id: "asc" }], ...skipTake(page),
      select: { id: true, provider: true, providerPaymentId: true, providerTransactionId: true, amountCents: true, currency: true, status: true, failureCode: true, createdAt: true, order: { select: { id: true, orderNumber: true } } },
    }),
    db.payment.count({ where }),
  ]);
  return paged(rows, total, page);
}

export interface WebhookRow {
  id: string;
  provider: string;
  eventId: string;
  receivedAt: Date;
  processedAt: Date | null;
}

/** Webhook deliveries the system has seen, newest first. Event bodies are not stored, so there is nothing sensitive here. */
export const listWebhookEvents = (db: Db, take = 25): Promise<WebhookRow[]> =>
  db.paymentWebhookEvent.findMany({ select: { id: true, provider: true, eventId: true, receivedAt: true, processedAt: true }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: Math.min(take, 100) });

// =============================== licence inventory ===============================

export type LicenceStatus = "available" | "reserved" | "assigned" | "delivered" | "revoked" | "invalid";

/**
 * One inventory entry as the admin may see it. The licence key itself is NOT here: neither the ciphertext nor its
 * fingerprint is selected, so no listing can leak a key. `keyShown` is always false, for the UI to say so.
 */
export interface LicenceRow {
  id: string;
  variant: { id: string; name: string; slug: string };
  supplier: { id: string; name: string } | null;
  status: LicenceStatus;
  reservedUntil: Date | null;
  acquisitionCostCents: number | null;
  currency: string | null;
  createdAt: Date;
  keyShown: false;
}

export async function listLicences(db: Db, f: { variantId?: string; supplierId?: string; status?: LicenceStatus; q?: string; batchId?: string }, page: PageRequest): Promise<Paged<LicenceRow>> {
  const where: Prisma.LicenceInventoryWhereInput = { ...(f.q ? { variant: { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { sku: { contains: f.q, mode: "insensitive" } }] } } : {}), ...(f.batchId ? { batchId: f.batchId } : {}), ...(f.variantId ? { variantId: f.variantId } : {}), ...(f.supplierId ? { supplierId: f.supplierId } : {}), ...(f.status ? { status: f.status } : {}) };
  const [rows, total] = await Promise.all([
    db.licenceInventory.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(page),
      select: { id: true, status: true, reservedUntil: true, acquisitionCostCents: true, currency: true, createdAt: true, variant: { select: { id: true, name: true, slug: true } }, supplier: { select: { id: true, name: true } } },
    }),
    db.licenceInventory.count({ where }),
  ]);
  return paged(rows.map((r) => ({ ...r, keyShown: false as const })), total, page);
}

export interface StockByProduct {
  variantId: string;
  name: string;
  available: number;
  reserved: number;
  assigned: number;
  total: number;
}

/** Products that have inventory, with the available count: a product with zero available is a shortage. Paged by product. */
export async function stockByProduct(db: Db, page: PageRequest): Promise<Paged<StockByProduct>> {
  const groupedAll = await db.licenceInventory.groupBy({ by: ["variantId"], _count: { _all: true }, orderBy: { variantId: "asc" }, skip: skipTake(page).skip, take: page.pageSize });
  const [{ n: totalGroups }] = await db.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT "variantId")::int AS n FROM "LicenceInventory"`;
  const ids = groupedAll.map((g) => g.variantId);
  const [byStatus, names] = ids.length
    ? await Promise.all([
        db.licenceInventory.groupBy({ by: ["variantId", "status"], where: { variantId: { in: ids } }, _count: { _all: true } }),
        db.productVariant.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      ])
    : [[], []];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const items = ids.map((variantId): StockByProduct => {
    const mine = byStatus.filter((g) => g.variantId === variantId);
    const n = (s: string) => mine.find((g) => g.status === s)?._count._all ?? 0;
    return { variantId, name: nameOf.get(variantId) ?? variantId, available: n("available"), reserved: n("reserved"), assigned: n("assigned") + n("delivered"), total: mine.reduce((sum, g) => sum + g._count._all, 0) };
  });
  return paged(items, totalGroups, page);
}

export interface AssignmentRow {
  id: string;
  order: { id: string; orderNumber: string };
  productName: string;
  inventoryId: string;
  assignedAt: Date;
  deliveredAt: Date | null;
  revokedAt: Date | null;
}

export async function listAssignments(db: Db, f: { orderId?: string }, page: PageRequest): Promise<Paged<AssignmentRow>> {
  const where: Prisma.LicenceAssignmentWhereInput = f.orderId ? { orderItem: { orderId: f.orderId } } : {};
  const [rows, total] = await Promise.all([
    db.licenceAssignment.findMany({
      where, orderBy: [{ assignedAt: "desc" }, { id: "desc" }], ...skipTake(page),
      select: { id: true, inventoryId: true, assignedAt: true, deliveredAt: true, revokedAt: true, orderItem: { select: { productName: true, order: { select: { id: true, orderNumber: true } } } } },
    }),
    db.licenceAssignment.count({ where }),
  ]);
  return paged(rows.map((r) => ({ id: r.id, order: r.orderItem.order, productName: r.orderItem.productName, inventoryId: r.inventoryId, assignedAt: r.assignedAt, deliveredAt: r.deliveredAt, revokedAt: r.revokedAt })), total, page);
}

// =============================== administrators ===============================

export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: "admin" | "super_admin";
  status: "active" | "disabled";
  /** Two-step verification is on. */
  mfaEnabled: boolean;
  createdAt: Date;
  lastActiveAt: Date | null;
}

/** Credentials are not selectable here: no password hash, session token or session id. */
export async function listAdminUsers(db: Db, page: PageRequest): Promise<Paged<AdminUserRow>> {
  const [rows, total] = await Promise.all([
    db.adminUser.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...skipTake(page), select: { id: true, email: true, name: true, role: true, status: true, mfaEnabledAt: true, createdAt: true } }),
    db.adminUser.count(),
  ]);
  const activity = rows.length ? await db.authSession.groupBy({ by: ["adminId"], where: { adminId: { in: rows.map((r) => r.id) } }, _max: { lastUsedAt: true } }) : [];
  const last = new Map(activity.map((a) => [a.adminId, a._max.lastUsedAt]));
  return paged(rows.map(({ mfaEnabledAt, ...r }) => ({ ...r, mfaEnabled: mfaEnabledAt !== null, lastActiveAt: last.get(r.id) ?? null })), total, page);
}

/**
 * Changes another administrator's role or status. The actor id comes from the session, never the request. A role
 * or status change ends the target's sessions, so they sign in again under the new terms.
 */
export function changeAdminUser(client: PrismaClient, actor: AuditActor, targetId: string, change: { role?: "admin" | "super_admin"; status?: "active" | "disabled" }, now: Date) {
  return inTransaction(client, async (tx) => {
    // One administrator change at a time: two concurrent demotions (A demotes B while B demotes A) are applied one
    // after the other, so the system cannot end up with no super administrator.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('AdminUser.role-and-status'))`;
    // The actor's authority is re-checked against the database inside the lock: a role that was removed a moment ago no longer counts.
    const actorRow = await tx.adminUser.findUnique({ where: { id: actor.adminId }, select: { role: true, status: true } });
    if (!actorRow || actorRow.status !== "active" || !permissionsOf(actorRow.role).includes("admins:manage")) throw new AdminRuleError("forbidden", "You no longer have permission to manage administrators.");
    const target = await tx.adminUser.findUnique({ where: { id: targetId }, select: { id: true, role: true, status: true } });
    if (!target) throw notFound("The administrator");
    const activeSuperAdmins = await tx.adminUser.count({ where: { role: "super_admin", status: "active" } });
    checkAdminChange({ actorId: actor.adminId, target, ...change, activeSuperAdmins });
    const diff = diffFields(target, change, ["role", "status"]);
    if (Object.keys(diff).length === 0) return { id: targetId, changed: false };
    await tx.adminUser.update({ where: { id: targetId }, data: change, select: { id: true } });
    const sessionsEnded = (await tx.authSession.updateMany({ where: { adminId: targetId, revokedAt: null }, data: { revokedAt: now } })).count;
    if (diff.role) await appendAudit(tx, actor, { action: "admin.role", entityType: "AdminUser", entityId: targetId, metadata: { from: target.role, to: change.role, sessionsEnded } });
    if (diff.status) await appendAudit(tx, actor, { action: "admin.status", entityType: "AdminUser", entityId: targetId, metadata: { from: target.status, to: change.status, sessionsEnded } });
    return { id: targetId, changed: true };
  });
}

// ---------- dashboard: inventory alerts and revenue ----------

/**
 * At or below this many available keys a product is flagged "low". Precedence: the product's own `lowStockThreshold`, else the default the
 * owner sets in Business settings, else this value (used only if the settings row is missing).
 */
export const LOW_STOCK_THRESHOLD = 10;
/**
 * SQL for a key the next buyer can take: available, or reserved with a hold that has run out. One clock for every figure: the application's
 * `now`, passed as a Date (a UTC instant), the same value the reserve rule compares against. The database zone never enters into it.
 */
const sellable = (now: Date) => Prisma.sql`((l.status = 'available' OR (l.status = 'reserved' AND l."reservedUntil" <= ${now})) AND (l."expiresAt" IS NULL OR l."expiresAt" > ${now}))`;
const heldNow = (now: Date) => Prisma.sql`(l.status = 'reserved' AND l."reservedUntil" > ${now})`;
const thresholdOf = Prisma.sql`COALESCE(v."lowStockThreshold", (SELECT bs."lowStockThreshold" FROM "BusinessSettings" bs WHERE bs.id = 'default'), ${LOW_STOCK_THRESHOLD})`;

/** The default threshold in force (Business settings, else LOW_STOCK_THRESHOLD). */
export async function defaultLowStockThreshold(db: Db): Promise<number> {
  return (await db.businessSettings.findUnique({ where: { id: "default" }, select: { lowStockThreshold: true } }))?.lowStockThreshold ?? LOW_STOCK_THRESHOLD;
}

export interface InventoryAlert {
  variantId: string;
  name: string;
  variantLabel: string | null;
  available: number;
}

/**
 * Active commercial products whose available keys are at or below the threshold, emptiest first (0 = out of stock).
 * Counts only: no key, ciphertext or fingerprint is read.
 */
export async function inventoryAlerts(db: Db, limit = 10, now: Date = new Date()): Promise<InventoryAlert[]> {
  const rows = await db.$queryRaw<{ id: string; name: string; variantLabel: string | null; available: number }[]>`
    SELECT v.id, v.name, v."variantLabel", COUNT(l.id) FILTER (WHERE ${sellable(now)})::int AS available
    FROM "ProductVariant" v
    LEFT JOIN "LicenceInventory" l ON l."variantId" = v.id
    WHERE v.origin = 'commercial' AND v.status = 'active'
    GROUP BY v.id
    HAVING COUNT(l.id) FILTER (WHERE ${sellable(now)}) <= ${thresholdOf}
    ORDER BY available ASC, v.name ASC
    LIMIT ${limit}`;
  return rows.map((r) => ({ variantId: r.id, name: r.name, variantLabel: r.variantLabel, available: r.available }));
}

export type StockLevel = "out" | "low" | "ok";
export const STOCK_LEVELS: readonly StockLevel[] = ["out", "low", "ok"];

export interface InventoryRow {
  variantId: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
  status: string;
  total: number;
  available: number;
  reserved: number;
  assigned: number;
  /** Revoked or invalid: held but not sellable. */
  disabled: number;
  /** The available count at or below which the product is "low" (its own setting, else the default). */
  threshold: number;
  level: StockLevel;
}

/**
 * Every commercial product with its key counts by status, so a product with no keys at all shows as out of stock.
 * Counts only: no key, ciphertext or fingerprint is read. Paged by product, emptiest first.
 */
export async function inventoryOverview(db: Db, f: { q?: string; level?: StockLevel }, page: PageRequest, now: Date = new Date()): Promise<Paged<InventoryRow>> {
  const pattern = f.q ? `%${f.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  const search = pattern ? Prisma.sql`AND (v.name ILIKE ${pattern} OR v.sku ILIKE ${pattern})` : Prisma.empty;
  const avail = Prisma.sql`COUNT(l.id) FILTER (WHERE ${sellable(now)})`;
  const having =
    f.level === "out" ? Prisma.sql`HAVING ${avail} = 0`
    : f.level === "low" ? Prisma.sql`HAVING ${avail} BETWEEN 1 AND ${thresholdOf}`
    : f.level === "ok" ? Prisma.sql`HAVING ${avail} > ${thresholdOf}`
    : Prisma.empty;
  const base = Prisma.sql`FROM "ProductVariant" v LEFT JOIN "LicenceInventory" l ON l."variantId" = v.id WHERE v.origin = 'commercial' ${search} GROUP BY v.id ${having}`;
  const { skip, take } = skipTake(page);
  const [rows, totals] = await Promise.all([
    db.$queryRaw<{ id: string; name: string; variantLabel: string | null; sku: string | null; status: string; total: number; available: number; reserved: number; assigned: number; disabled: number; threshold: number }[]>`
      SELECT v.id, v.name, v."variantLabel", v.sku, v.status::text AS status,
        COUNT(l.id)::int AS total,
        ${avail}::int AS available,
        COUNT(l.id) FILTER (WHERE ${heldNow(now)})::int AS reserved,
        COUNT(l.id) FILTER (WHERE l.status IN ('assigned', 'delivered'))::int AS assigned,
        COUNT(l.id) FILTER (WHERE l.status IN ('revoked', 'invalid'))::int AS disabled,
        ${thresholdOf}::int AS threshold
      ${base} ORDER BY available ASC, v.name ASC, v.id ASC LIMIT ${take} OFFSET ${skip}`,
    db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (SELECT v.id ${base}) t`,
  ]);
  const items = rows.map((r): InventoryRow => ({
    variantId: r.id, name: r.name, variantLabel: r.variantLabel, sku: r.sku, status: r.status,
    total: r.total, available: r.available, reserved: r.reserved, assigned: r.assigned, disabled: r.disabled, threshold: r.threshold,
    level: r.available === 0 ? "out" : r.available <= r.threshold ? "low" : "ok",
  }));
  return paged(items, totals[0]?.n ?? 0, page);
}

export interface RevenueRow {
  currency: string;
  /** Net: gross - refunds. This is the figure the dashboard shows. */
  totalCents: number;
  /** Total of every order that has been paid (a partially or fully refunded order is still a sale). */
  grossCents: number;
  /** Refunds the provider confirmed (status succeeded). A refund that is only requested or in flight is not subtracted. */
  refundedCents: number;
}

/**
 * Money taken, per currency (currencies are never added together): what was paid, minus what the provider confirmed as refunded. It
 * agrees with the Sales report (repositories/reports.ts), whose gross, refunded and net figures it reproduces for the same window:
 *   - a sale is an order that was paid, whatever happened to it afterwards, so a partially or fully refunded order stays in the gross and
 *     its refunds come off separately (counting only `paymentStatus = paid` dropped the WHOLE order after a partial refund);
 *   - an order that never reached "paid" (pending, failed, cancelled) is never a sale;
 *   - without `range` the figure is all-time and an order counts if it has a "paid" event or its payment status says it was paid;
 *     with `range` an order counts in the window of its FIRST "paid" event and a refund in the window it completed, like the report.
 */
export async function paidRevenue(db: Db, range?: { from: Date; to: Date }): Promise<RevenueRow[]> {
  const paid = range
    ? Prisma.sql`SELECT e."orderId" AS id FROM "OrderStatusEvent" e WHERE e."toStatus" = 'paid' GROUP BY e."orderId" HAVING MIN(e."createdAt") >= ${range.from} AND MIN(e."createdAt") < ${range.to}`
    : Prisma.sql`SELECT o.id FROM "Order" o WHERE o."paymentStatus" IN ('paid', 'partially_refunded', 'refunded') OR EXISTS (SELECT 1 FROM "OrderStatusEvent" e WHERE e."orderId" = o.id AND e."toStatus" = 'paid')`;
  const window = range ? Prisma.sql`AND "completedAt" >= ${range.from} AND "completedAt" < ${range.to}` : Prisma.empty;
  const [sales, refunds] = await Promise.all([
    db.$queryRaw<{ currency: string; gross: bigint | null }[]>`WITH p AS (${paid}) SELECT o.currency, SUM(o."totalCents")::bigint AS gross FROM p JOIN "Order" o ON o.id = p.id GROUP BY o.currency`,
    db.$queryRaw<{ currency: string; refunded: bigint | null }[]>`SELECT currency, SUM("amountCents")::bigint AS refunded FROM "Refund" WHERE status = 'succeeded' ${window} GROUP BY currency`,
  ]);
  const n = (v: bigint | null | undefined) => Number(v ?? 0);
  const currencies = [...new Set([...sales.map((s) => s.currency), ...refunds.map((r) => r.currency)])].sort();
  return currencies.map((currency) => {
    const grossCents = n(sales.find((s) => s.currency === currency)?.gross);
    const refundedCents = n(refunds.find((r) => r.currency === currency)?.refunded);
    return { currency, totalCents: grossCents - refundedCents, grossCents, refundedCents };
  });
}

// =============================== one licence key ===============================

export interface LicenceDetail {
  id: string;
  status: LicenceStatus;
  /** Supplier-confirmed end of the licence term (UTC) and where the supplier confirmed it; both null when none is recorded. */
  expiresAt: Date | null;
  expiryRef: string | null;
  createdAt: Date;
  updatedAt: Date;
  reservedUntil: Date | null;
  acquisitionCostCents: number | null;
  currency: string | null;
  /** From the import's metadata: "admin-import" for keys stocked through the admin. */
  source: string | null;
  region: string | null;
  variant: { id: string; name: string; variantLabel: string | null; sku: string | null; region: string | null };
  supplier: { id: string; name: string } | null;
  supplierSku: string | null;
  order: { id: string; orderNumber: string; status: string; productName: string } | null;
  /** The import this key arrived in; null for keys stocked before batches were recorded. */
  batch: { id: string; createdAt: Date; importedByEmail: string; purchaseReference: string | null } | null;
  assignment: { assignedAt: Date; deliveredAt: Date | null; revokedAt: Date | null } | null;
  keyShown: false;
}

/**
 * Safe metadata of one inventory record. The select names every column: the encrypted key and its fingerprint are not
 * among them, and `metadata` is reduced to two known text fields before it leaves this function.
 */
export async function getLicenceDetail(db: Db, id: string): Promise<LicenceDetail | null> {
  const r = await db.licenceInventory.findUnique({
    where: { id },
    select: {
      id: true, status: true, createdAt: true, updatedAt: true, reservedUntil: true, acquisitionCostCents: true, currency: true, metadata: true, expiresAt: true, expiryRef: true,
      variant: { select: { id: true, name: true, variantLabel: true, sku: true, region: true } },
      supplier: { select: { id: true, name: true } },
      supplierProduct: { select: { supplierSku: true } },
      batch: { select: { id: true, createdAt: true, importedByEmail: true, purchaseReference: true } },
      reservedForOrderItem: { select: { productName: true, order: { select: { id: true, orderNumber: true, status: true } } } },
      assignment: { select: { assignedAt: true, deliveredAt: true, revokedAt: true } },
    },
  });
  if (!r) return null;
  const meta = (r.metadata ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 60) : null);
  return {
    id: r.id, status: r.status, expiresAt: r.expiresAt, expiryRef: r.expiryRef, createdAt: r.createdAt, updatedAt: r.updatedAt, reservedUntil: r.reservedUntil, acquisitionCostCents: r.acquisitionCostCents, currency: r.currency,
    source: str(meta.source), region: str(meta.region), variant: r.variant, supplier: r.supplier, supplierSku: r.supplierProduct?.supplierSku ?? null,
    order: r.reservedForOrderItem ? { ...r.reservedForOrderItem.order, productName: r.reservedForOrderItem.productName } : null,
    batch: r.batch, assignment: r.assignment, keyShown: false,
  };
}

// =============================== import batches ===============================

export interface BatchRow {
  id: string;
  createdAt: Date;
  importedByEmail: string;
  purchaseReference: string | null;
  sourceName: string | null;
  acquisitionCostCents: number | null;
  currency: string | null;
  keyCount: number;
  /** What the file held when it was committed; null for batches recorded before these counts existed. */
  rowsTotal: number | null;
  rowsDuplicate: number | null;
  rowsInvalid: number | null;
  /** Keys of this batch that are still available to sell. */
  available: number;
}

const batchSelect = { id: true, createdAt: true, importedByEmail: true, purchaseReference: true, sourceName: true, acquisitionCostCents: true, currency: true, keyCount: true, rowsTotal: true, rowsDuplicate: true, rowsInvalid: true } as const;

/** Newest first. Counts only: no key, ciphertext or fingerprint is read. */
export async function listBatches(db: Db, page: PageRequest): Promise<Paged<BatchRow>> {
  const [rows, total] = await Promise.all([db.licenceBatch.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(page), select: batchSelect }), db.licenceBatch.count()]);
  const ids = rows.map((r) => r.id);
  const avail = ids.length ? await db.licenceInventory.groupBy({ by: ["batchId"], where: { batchId: { in: ids }, status: "available" }, _count: { _all: true } }) : [];
  const availOf = new Map(avail.map((g) => [g.batchId, g._count._all]));
  return paged(rows.map((r) => ({ ...r, available: availOf.get(r.id) ?? 0 })), total, page);
}

export interface BatchDetail extends Omit<BatchRow, "available"> {
  byStatus: Record<LicenceStatus, number>;
  byProduct: { variantId: string; name: string; supplier: { id: string; name: string } | null; keys: number }[];
}

export async function getBatchDetail(db: Db, id: string): Promise<BatchDetail | null> {
  const batch = await db.licenceBatch.findUnique({ where: { id }, select: batchSelect });
  if (!batch) return null;
  const [statuses, groups] = await Promise.all([
    db.licenceInventory.groupBy({ by: ["status"], where: { batchId: id }, _count: { _all: true } }),
    db.licenceInventory.groupBy({ by: ["variantId", "supplierId"], where: { batchId: id }, _count: { _all: true }, orderBy: { variantId: "asc" }, take: 100 }),
  ]);
  const [variants, suppliers] = await Promise.all([
    db.productVariant.findMany({ where: { id: { in: groups.map((g) => g.variantId) } }, select: { id: true, name: true, variantLabel: true } }),
    db.supplier.findMany({ where: { id: { in: groups.flatMap((g) => (g.supplierId ? [g.supplierId] : [])) } }, select: { id: true, name: true } }),
  ]);
  const byStatus: Record<LicenceStatus, number> = { available: 0, reserved: 0, assigned: 0, delivered: 0, revoked: 0, invalid: 0 };
  for (const s of statuses) byStatus[s.status] = s._count._all;
  const nameOf = new Map(variants.map((v) => [v.id, v.variantLabel ? `${v.name} (${v.variantLabel})` : v.name]));
  const supplierOf = new Map(suppliers.map((s) => [s.id, s]));
  return {
    ...batch,
    byStatus,
    byProduct: groups.map((g) => ({ variantId: g.variantId, name: nameOf.get(g.variantId) ?? g.variantId, supplier: g.supplierId ? supplierOf.get(g.supplierId) ?? null : null, keys: g._count._all })),
  };
}

export interface StockableProduct {
  id: string;
  slug: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
}

/** Commercial products, the only ones that can hold keys: the choices of the import form. Names only, no stock figures. */
export async function stockableProducts(db: Db, limit = 1000): Promise<StockableProduct[]> {
  return db.productVariant.findMany({ where: { origin: "commercial" }, select: { id: true, slug: true, name: true, variantLabel: true, sku: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: limit });
}

export interface LicenceTrailRow {
  type: string;
  actor: string;
  at: Date;
  orderId: string;
}

/** What happened to one key in the order lifecycle (reserved, sold, delivered, released), oldest first. Event rows hold key ids only. */
export async function getLicenceTrail(db: Db, id: string, limit = 30): Promise<LicenceTrailRow[]> {
  const rows = await db.$queryRaw<{ type: string; actor: string; createdAt: Date; orderId: string }[]>`
    SELECT type::text AS type, actor, "createdAt", "orderId" FROM "FulfilmentEvent"
    WHERE detail->'licenceIds' @> to_jsonb(${id}::text)
    ORDER BY "createdAt" ASC, id ASC LIMIT ${limit}`;
  return rows.map((r) => ({ type: r.type, actor: r.actor, at: r.createdAt, orderId: r.orderId }));
}

// =============================== manual fulfilment: what staff may choose, and what the customer was told ===============================

export interface SelectableKey {
  /** The inventory entry (never the key itself: no listing leaks a key). */
  id: string;
  /** "held": reserved for this very line at checkout (a stock hold, not a selection). "available": in stock. */
  state: "held" | "available";
  supplier: string | null;
  addedAt: Date;
  expiresAt: Date | null;
}

export interface SelectableLine {
  orderItemId: string;
  quantity: number;
  keys: SelectableKey[];
}

/** For each line of an order: the inventory entries a staff member may select (held for this line, or in stock, same product, not expired). At most 200 per line. */
export async function getSelectableKeys(db: Db, orderId: string, now: Date): Promise<SelectableLine[]> {
  const items = await db.orderItem.findMany({ where: { orderId }, select: { id: true, variantId: true, quantity: true }, orderBy: { id: "asc" } });
  const out: SelectableLine[] = [];
  for (const i of items) {
    if (!i.variantId) { out.push({ orderItemId: i.id, quantity: i.quantity, keys: [] }); continue; }
    const rows = await db.licenceInventory.findMany({
      where: { variantId: i.variantId, AND: [{ OR: [{ status: "available" }, { status: "reserved", reservedForOrderItemId: i.id }, { status: "reserved", reservedUntil: { lte: now } }] }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] },
      select: { id: true, reservedForOrderItemId: true, createdAt: true, expiresAt: true, supplier: { select: { name: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 200,
    });
    const keys = rows.map((r): SelectableKey => ({ id: r.id, state: r.reservedForOrderItemId === i.id ? "held" : "available", supplier: r.supplier?.name ?? null, addedAt: r.createdAt, expiresAt: r.expiresAt }));
    keys.sort((a, b) => Number(b.state === "held") - Number(a.state === "held"));
    out.push({ orderItemId: i.id, quantity: i.quantity, keys });
  }
  return out;
}
