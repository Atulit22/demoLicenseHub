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
export async function dashboardCounts(db: Db): Promise<DashboardCounts> {
  const pricedWhere: Prisma.VariantPriceWhereInput = { OR: [{ sellingPriceCents: { not: null }, priceBasis: "licensehub" }, { referencePriceCents: { not: null } }] };
  const [
    total, reference, active, unpriced, unavailable, pendingReview,
    suppliers, activeSuppliers, confirmedAgreements, mappings, mapped,
    openCarts, orders, pendingPayments, fulfilledOrders, payments,
    customers, suspended,
    licenceGroups,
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
    db.adminUser.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const lic = Object.fromEntries(licenceGroups.map((g) => [g.status, g._count._all])) as Record<string, number | undefined>;
  const adm = Object.fromEntries(adminGroups.map((g) => [g.status, g._count._all])) as Record<string, number | undefined>;
  return {
    catalogue: { total, reference, commercial: total - reference, active, unpriced, unavailable, pendingReview },
    supply: { suppliers, activeSuppliers, confirmedAgreements, mappings, mapped, unmapped: mappings - mapped },
    commerce: { openCarts, orders, pendingPayments, fulfilledOrders, payments },
    customers: { registered: customers, suspended },
    licences: { total: licenceGroups.reduce((n, g) => n + g._count._all, 0), available: lic.available ?? 0, reserved: lic.reserved ?? 0, assigned: lic.assigned ?? 0, delivered: lic.delivered ?? 0, invalid: (lic.invalid ?? 0) + (lic.revoked ?? 0) },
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
  customer: { id: string; email: string; name: string | null };
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  taxBasis: string;
  billingAddress: unknown;
  shippingAddress: unknown;
  placedAt: Date | null;
  createdAt: Date;
  items: { id: string; productName: string; variantLabel: string | null; publisherName: string; sku: string | null; productSnapshot: unknown; quantity: number; unitPriceCents: number; taxRateBps: number; taxCents: number; totalCents: number; licencesAssigned: number }[];
  events: { fromStatus: string | null; toStatus: string; actor: string; reason: string | null; createdAt: Date }[];
  payments: { id: string; provider: string; providerPaymentId: string | null; amountCents: number; currency: string; status: string; failureCode: string | null; createdAt: Date }[];
}

/** The order exactly as it was sold: line items, prices, tax and addresses are the stored snapshot, never today's catalogue. */
export async function getOrderDetail(db: Db, id: string): Promise<OrderDetail | null> {
  const row = await db.order.findUnique({
    where: { id },
    select: {
      ...orderSelect,
      customer: { select: { id: true, email: true, name: true } },
      items: { select: { ...orderSelect.items.select, _count: { select: { assignments: true } } }, orderBy: { id: "asc" } },
      payments: { select: { id: true, provider: true, providerPaymentId: true, amountCents: true, currency: true, status: true, failureCode: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 50 },
    },
  });
  if (!row) return null;
  return {
    id: row.id, orderNumber: row.orderNumber, customer: row.customer, status: row.status, paymentStatus: row.paymentStatus, fulfilmentStatus: row.fulfilmentStatus, currency: row.currency,
    subtotalCents: row.subtotalCents, discountCents: row.discountCents, taxCents: row.taxCents, totalCents: row.totalCents, taxBasis: row.taxBasis,
    billingAddress: row.billingAddress, shippingAddress: row.shippingAddress, placedAt: row.placedAt, createdAt: row.createdAt,
    items: row.items.map((i) => ({ id: i.id, productName: i.productName, variantLabel: i.variantLabel, publisherName: i.publisherName, sku: i.sku, productSnapshot: i.productSnapshot, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBps: i.taxRateBps, taxCents: i.taxCents, totalCents: i.totalCents, licencesAssigned: i._count.assignments })),
    events: row.events, payments: row.payments,
  };
}

// =============================== payments ===============================

export interface PaymentRow {
  id: string;
  order: { id: string; orderNumber: string };
  provider: string;
  providerPaymentId: string | null;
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
    ...(f.q ? { OR: [{ id: { contains: f.q } }, { providerPaymentId: { contains: f.q, mode: "insensitive" } }, { order: { orderNumber: { contains: f.q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.payment.findMany({
      where, orderBy: [{ createdAt: dir }, { id: "asc" }], ...skipTake(page),
      select: { id: true, provider: true, providerPaymentId: true, amountCents: true, currency: true, status: true, failureCode: true, createdAt: true, order: { select: { id: true, orderNumber: true } } },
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

export async function listLicences(db: Db, f: { variantId?: string; supplierId?: string; status?: LicenceStatus }, page: PageRequest): Promise<Paged<LicenceRow>> {
  const where: Prisma.LicenceInventoryWhereInput = { ...(f.variantId ? { variantId: f.variantId } : {}), ...(f.supplierId ? { supplierId: f.supplierId } : {}), ...(f.status ? { status: f.status } : {}) };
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
  createdAt: Date;
  lastActiveAt: Date | null;
}

/** Credentials are not selectable here: no password hash, session token or session id. */
export async function listAdminUsers(db: Db, page: PageRequest): Promise<Paged<AdminUserRow>> {
  const [rows, total] = await Promise.all([
    db.adminUser.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...skipTake(page), select: { id: true, email: true, name: true, role: true, status: true, createdAt: true } }),
    db.adminUser.count(),
  ]);
  const activity = rows.length ? await db.authSession.groupBy({ by: ["adminId"], where: { adminId: { in: rows.map((r) => r.id) } }, _max: { lastUsedAt: true } }) : [];
  const last = new Map(activity.map((a) => [a.adminId, a._max.lastUsedAt]));
  return paged(rows.map((r) => ({ ...r, lastActiveAt: last.get(r.id) ?? null })), total, page);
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
