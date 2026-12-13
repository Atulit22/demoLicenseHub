// Admin reads. One function per screen, shared by the pages and by the GET endpoints, so a list means the same
// thing in both. Each function checks the permission itself (`requirePermission` throws AuthorizationError), so
// a page that forgets its own check still cannot read: authorization is not a UI concern.

import { requirePermission } from "../auth/authorization";
import type { AdminSession } from "../auth/types";
import type { PrismaClient } from "../db/prisma";
import * as audit from "../repositories/adminAudit";
import * as cat from "../repositories/adminCatalogue";
import * as coupon from "../repositories/adminCoupons";
import * as supportRepo from "../repositories/support";
import { getLicenceReportForTicket } from "../repositories/licenceReports";
import * as business from "../repositories/business";
import * as reports from "../repositories/reports";
import * as com from "../repositories/adminCommerce";
import * as imp from "../repositories/adminProductImport";
import * as sup from "../repositories/adminSupply";
import { listMySessions, mySecurity } from "../auth/adminAccount";
import { loadConfig } from "../commerce/config";
import { JOBS } from "../jobs";
import { listExceptions } from "../repositories/opsExceptions";
import { listProviderCases } from "../repositories/providerCases";
import { getEffectiveNavigation } from "../repositories/navigation";
import { outboxCounts, recentOutbox } from "../repositories/emailOutbox";
import { getOrderEmailStages } from "../repositories/orderEmails";
import { latestRuns, listJobRuns } from "../repositories/jobRuns";
import { listInvitations } from "../repositories/adminLifecycle";
import { findAdminById } from "../repositories/auth";
import { describeConfig, type ConfigReport } from "./config";
import { launchReadiness, type ReadinessReport } from "./readiness";
import { legalTextsApproved } from "../../lib/legal";
import { dateParam, idParam, one, oneOf, pageOf, productFilter, productSort, orderFilter, licenceStatusParam, paymentStatusParam, searchText, sortDir } from "./parse";
import type { SearchInput } from "./paging";
import { SUPPLIER_TYPES, MAPPING_STATUSES } from "./parse";

type Env = Record<string, string | undefined>;

/** Everything a read needs. `session` is the server-established admin session; nothing in it comes from a request body. */
export interface ReadCtx {
  db: PrismaClient;
  now: Date;
  env: Env;
  session: AdminSession;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  role: "admin" | "super_admin";
  /** Two-step verification is on for this account. */
  mfaEnabled: boolean;
}

/** The signed-in administrator's own record (null if the account has gone). Safe fields only. */
export async function loadMe(db: PrismaClient, session: AdminSession): Promise<Me | null> {
  const a = await findAdminById(db, session.id);
  return a && a.status === "active" ? { id: a.id, email: a.email, name: a.name, role: a.role, mfaEnabled: a.mfaEnabledAt !== null } : null;
}

// ---------- dashboard ----------

export interface Dashboard {
  counts: com.DashboardCounts;
  config: ConfigReport;
  recentAudit: audit.AuditRow[];
  /** Present only for an administrator who may read them. */
  alerts: com.InventoryAlert[] | null;
  recentOrders: com.OrderRow[] | null;
  revenue: { currency: string; totalCents: number }[] | null;
  support: { open: number; pendingRefunds: number; openLicenceReports: number } | null;
  lowStockThreshold: number;
  /** What is still missing before ordering can be opened. Present only for an administrator who may read the configuration (settings:read). */
  readiness: ReadinessReport | null;
}

export async function dashboard(ctx: ReadCtx): Promise<Dashboard> {
  requirePermission(ctx.session, "dashboard:read");
  const [counts, reachable] = await Promise.all([com.dashboardCounts(ctx.db, ctx.now), com.pingDatabase(ctx.db)]);
  // Recent activity is shown only to someone who may read the audit log, and only if there is any.
  const canAudit = requirePermissionQuiet(ctx.session, "audit:read");
  const recentAudit = canAudit ? (await audit.listAudit(ctx.db, {}, { page: 1, pageSize: 8 })).items : [];
  const [alerts, recentOrders, revenue, support, lowStockThreshold] = await Promise.all([
    requirePermissionQuiet(ctx.session, "licences:read") ? com.inventoryAlerts(ctx.db, 10, ctx.now) : null,
    requirePermissionQuiet(ctx.session, "orders:read") ? com.listOrders(ctx.db, {}, { page: 1, pageSize: 5 }, "created", "desc").then((l) => l.items) : null,
    requirePermissionQuiet(ctx.session, "orders:read") ? com.paidRevenue(ctx.db) : null,
    requirePermissionQuiet(ctx.session, "support:read") ? supportRepo.countOpenTickets(ctx.db) : null,
    com.defaultLowStockThreshold(ctx.db),
  ]);
  const config = describeConfig(ctx.env, reachable);
  const readiness = requirePermissionQuiet(ctx.session, "settings:read") ? launchReadiness({ config, sellerMissing: business.missingSellerDetails(await business.getBusinessSettings(ctx.db)), legalApproved: legalTextsApproved(), schedulerConfigured: Boolean(ctx.env.JOBS_SECRET && ctx.env.JOBS_SECRET.trim().length >= 32) }) : null;
  return { counts, config, recentAudit, alerts, recentOrders, revenue, support, lowStockThreshold, readiness };
}

function requirePermissionQuiet(session: AdminSession, permission: Parameters<typeof requirePermission>[1]): boolean {
  try {
    requirePermission(session, permission);
    return true;
  } catch {
    return false;
  }
}

// ---------- bulk product import ----------

export async function productImports(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  return { list: await imp.listProductImports(ctx.db, pageOf(sp)) };
}

export async function productImportDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "catalogue:read");
  const detail = await imp.getProductImportDetail(ctx.db, id);
  if (!detail) return null;
  const history = requirePermissionQuiet(ctx.session, "audit:read") ? await audit.recentAuditFor(ctx.db, "ProductImport", id, 10) : null;
  return { import: detail, history };
}

// ---------- catalogue ----------

export async function products(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  const filter = productFilter(sp);
  const { sort, dir } = productSort(sp);
  const [list, options] = await Promise.all([cat.listProducts(ctx.db, filter, pageOf(sp), sort, dir), cat.catalogueOptions(ctx.db)]);
  return { list, options, filter, sort, dir };
}

/** Publishers, categories and subcategories for the "new product" form. */
export async function productFormOptions(ctx: ReadCtx) {
  requirePermission(ctx.session, "catalogue:write");
  return cat.catalogueOptions(ctx.db);
}

export async function productDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "catalogue:read");
  const product = await cat.getProductDetail(ctx.db, id);
  if (!product) return null;
  const canAudit = requirePermissionQuiet(ctx.session, "audit:read");
  const [options, history] = await Promise.all([cat.catalogueOptions(ctx.db), canAudit ? audit.recentAuditFor(ctx.db, "ProductVariant", id) : Promise.resolve([])]);
  return { product, options, history };
}

export async function families(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  const f = { q: searchText(sp), publisherId: idParam(sp, "publisher"), categoryId: idParam(sp, "category") };
  const sort = oneOf(sp, "sort", ["name", "publisher", "updated"] as const) ?? "name";
  const dir = sortDir(sp, "asc");
  const [list, options] = await Promise.all([cat.listFamilies(ctx.db, f, pageOf(sp), sort, dir), cat.catalogueOptions(ctx.db)]);
  return { list, options, filter: f, sort, dir };
}

export async function familyDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "catalogue:read");
  const family = await cat.getFamily(ctx.db, id);
  if (!family) return null;
  return { family, options: await cat.catalogueOptions(ctx.db) };
}

export async function publishers(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  const sort = oneOf(sp, "sort", ["name", "updated", "families"] as const) ?? "name";
  const dir = sortDir(sp, "asc");
  const filter = { q: searchText(sp) };
  return { list: await cat.listPublishers(ctx.db, filter, pageOf(sp), sort, dir), filter, sort, dir };
}

export async function publisherDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "catalogue:read");
  return cat.getPublisher(ctx.db, id);
}

export async function categories(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  const sort = oneOf(sp, "sort", ["name", "updated"] as const) ?? "name";
  const dir = sortDir(sp, "asc");
  const filter = { q: searchText(sp) };
  return { list: await cat.listCategories(ctx.db, filter, pageOf(sp), sort, dir), filter, sort, dir };
}

export async function categoryDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "catalogue:read");
  return cat.getCategory(ctx.db, id);
}

export async function subcategories(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  const filter = { q: searchText(sp), categoryId: idParam(sp, "category") };
  const [list, options] = await Promise.all([cat.listSubcategories(ctx.db, filter, pageOf(sp)), cat.catalogueOptions(ctx.db)]);
  return { list, options, filter };
}

// ---------- pricing and availability ----------

export async function pricing(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "pricing:read");
  const filter = productFilter(sp);
  const { sort, dir } = productSort(sp);
  const [list, options] = await Promise.all([sup.listPricing(ctx.db, filter, pageOf(sp), sort, dir, ctx.now), cat.catalogueOptions(ctx.db)]);
  return { list, options, filter, sort, dir };
}

export async function availability(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "catalogue:read");
  const filter = productFilter(sp);
  const { sort, dir } = productSort(sp);
  const [list, options] = await Promise.all([cat.listProducts(ctx.db, filter, pageOf(sp), sort, dir), cat.catalogueOptions(ctx.db)]);
  return { list, options, filter, sort, dir };
}

// ---------- suppliers ----------

export async function suppliers(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "supplier:read");
  const active = one(sp, "active");
  const filter = { q: searchText(sp), active: active === "true" ? true : active === "false" ? false : undefined, type: oneOf(sp, "type", SUPPLIER_TYPES) };
  const sort = oneOf(sp, "sort", ["name", "updated"] as const) ?? "name";
  const dir = sortDir(sp, "asc");
  return { list: await sup.listSuppliers(ctx.db, filter, pageOf(sp), sort, dir), filter, sort, dir };
}

export async function supplierDetail(ctx: ReadCtx, id: string, sp: SearchInput) {
  requirePermission(ctx.session, "supplier:read");
  const supplier = await sup.getSupplier(ctx.db, id);
  if (!supplier) return null;
  const canAudit = requirePermissionQuiet(ctx.session, "audit:read");
  const [mappings, history] = await Promise.all([sup.listMappings(ctx.db, { supplierId: id }, pageOf(sp), ctx.now), canAudit ? audit.recentAuditFor(ctx.db, "Supplier", id) : Promise.resolve([])]);
  return { supplier, mappings, history };
}

export async function mappings(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "supplier:read");
  const filter = { q: searchText(sp), supplierId: idParam(sp, "supplier"), mappingStatus: oneOf(sp, "status", MAPPING_STATUSES) };
  const [list, suppliers] = await Promise.all([sup.listMappings(ctx.db, filter, pageOf(sp), ctx.now), sup.supplierOptions(ctx.db)]);
  return { list, suppliers, filter };
}

/** Suppliers to choose from when creating a mapping. */
export async function supplierChoices(ctx: ReadCtx) {
  requirePermission(ctx.session, "supplier:map");
  return sup.supplierOptions(ctx.db);
}

export async function mappingDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "supplier:read");
  const mapping = await sup.getMapping(ctx.db, id, ctx.now);
  if (!mapping) return null;
  const canAudit = requirePermissionQuiet(ctx.session, "audit:read");
  const [suppliers, history] = await Promise.all([sup.supplierOptions(ctx.db), canAudit ? audit.recentAuditFor(ctx.db, "SupplierProduct", id) : Promise.resolve([])]);
  return { mapping, suppliers, history };
}

// ---------- customers, orders, payments, licences ----------

export async function customers(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "customers:read");
  const verified = one(sp, "verified");
  const filter = { q: searchText(sp), status: oneOf(sp, "status", ["active", "suspended", "deleted"] as const), verified: verified === "yes" ? true : verified === "no" ? false : undefined };
  const sort = oneOf(sp, "sort", ["created", "email"] as const) ?? "created";
  const dir = sortDir(sp, "desc");
  return { list: await com.listCustomers(ctx.db, filter, pageOf(sp), sort, dir), filter, sort, dir };
}

export async function customerDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "customers:read");
  const customer = await com.getCustomerDetail(ctx.db, id, ctx.now);
  if (!customer) return null;
  const canAudit = requirePermissionQuiet(ctx.session, "audit:read");
  return { customer, history: canAudit ? await audit.recentAuditFor(ctx.db, "Customer", id) : [] };
}

export async function orders(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "orders:read");
  const filter = { ...orderFilter(sp), customerId: idParam(sp, "customer") };
  const sort = oneOf(sp, "sort", ["created", "total"] as const) ?? "created";
  const dir = sortDir(sp, "desc");
  return { list: await com.listOrders(ctx.db, filter, pageOf(sp), sort, dir), filter, sort, dir };
}

export async function orderDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "orders:read");
  return com.getOrderDetail(ctx.db, id);
}

/** The customer emails of one order as separate stages (receipt, welcome, licence ready), each with its own status. */
export async function orderEmailStages(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "orders:read");
  return getOrderEmailStages(ctx.db, id);
}

/** What a staff member may select for each line of a paid order (manual fulfilment). Needs the permission that approves. */
export async function orderSelectableKeys(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "licences:manage");
  return com.getSelectableKeys(ctx.db, id, new Date());
}

export async function payments(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "payments:read");
  const rawProvider = typeof sp.provider === "string" ? sp.provider : undefined;
  const filter = { q: searchText(sp), status: paymentStatusParam(sp), provider: rawProvider && /^[a-z]{2,20}$/.test(rawProvider) ? rawProvider : undefined };
  const [list, webhooks] = await Promise.all([com.listPayments(ctx.db, filter, pageOf(sp), sortDir(sp, "desc")), com.listWebhookEvents(ctx.db, 15)]);
  return { list, webhooks, filter };
}

export async function licences(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "licences:read");
  const filter = { q: searchText(sp), batchId: idParam(sp, "batch"), status: licenceStatusParam(sp), variantId: idParam(sp, "product"), supplierId: idParam(sp, "supplier") };
  const [list, stock, counts] = await Promise.all([com.listLicences(ctx.db, filter, pageOf(sp)), com.stockByProduct(ctx.db, { page: 1, pageSize: 10 }), com.dashboardCounts(ctx.db)]);
  return { list, stock, counts: counts.licences, filter };
}

export async function assignments(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "licences:read");
  return { list: await com.listAssignments(ctx.db, { orderId: idParam(sp, "order") }, pageOf(sp)) };
}

export async function licenceBatches(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "licences:read");
  return { list: await com.listBatches(ctx.db, pageOf(sp)) };
}

/** One import batch: provenance, the status of its keys, and its audit record for an administrator who may read the log. */
export async function licenceBatchDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "licences:read");
  const batch = await com.getBatchDetail(ctx.db, id);
  if (!batch) return null;
  const history = requirePermissionQuiet(ctx.session, "audit:read") ? await audit.recentAuditFor(ctx.db, "LicenceBatch", id, 10) : null;
  return { batch, history };
}

/** One inventory record's safe metadata, plus its audit history for an administrator who may read the audit log. */
export async function licenceDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "licences:read");
  const licence = await com.getLicenceDetail(ctx.db, id);
  if (!licence) return null;
  const history = requirePermissionQuiet(ctx.session, "audit:read") ? await audit.recentAuditFor(ctx.db, "LicenceInventory", id, 20) : null;
  const trail = await com.getLicenceTrail(ctx.db, id);
  return { licence, history, trail };
}

export async function inventory(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "licences:read");
  const filter = { q: searchText(sp), level: oneOf(sp, "level", com.STOCK_LEVELS) };
  const [list, counts] = await Promise.all([com.inventoryOverview(ctx.db, filter, pageOf(sp), ctx.now), com.dashboardCounts(ctx.db, ctx.now)]);
  return { list, counts: counts.licences, filter, threshold: await com.defaultLowStockThreshold(ctx.db) };
}

/** The products a key import can target (commercial only), for the import form's product picker. */
export async function stockableProducts(ctx: ReadCtx) {
  requirePermission(ctx.session, "licences:manage");
  return com.stockableProducts(ctx.db);
}

// ---------- system ----------

export async function adminUsers(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "admins:read");
  return { list: await com.listAdminUsers(ctx.db, pageOf(sp)) };
}

/** The signed-in administrator's own security overview: two-step state and live sessions (never a token). Needs no permission beyond being signed in. */
export async function accountOverview(ctx: ReadCtx) {
  const config = loadConfig(ctx.env);
  const base = { db: ctx.db, now: ctx.now, mfaRequired: config.adminMfaRequired, masterKey: config.encryptionKey };
  const [me, security, sessions] = await Promise.all([loadMe(ctx.db, ctx.session), mySecurity(base, ctx.session.id), listMySessions(base, ctx.session.id)]);
  return { me, security, sessions: sessions.map((s) => ({ id: s.id, current: s.id === ctx.session.sessionId, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, expiresAt: s.expiresAt, device: s.userAgent ?? "Unknown browser" })) };
}

export async function invitations(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "admins:read");
  return { list: await listInvitations(ctx.db, pageOf(sp), ctx.now) };
}

/** Commerce > Exceptions: what needs a person, open first. */
export async function exceptions(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "orders:read");
  return { list: await listExceptions(ctx.db, { status: oneOf(sp, "status", ["open", "resolved"] as const) }, pageOf(sp)) };
}

/** Commerce > Exceptions > Provider cases: refunds and disputes at the provider that Tresbizz did not make, open first, with the state of their alert email. */
export async function providerCases(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "payments:read");
  return { list: await listProviderCases(ctx.db, { status: oneOf(sp, "status", ["open", "resolved"] as const) }, pageOf(sp)) };
}

/** System > Jobs: each job's schedule and last run, the email queue, and the run history. */
export async function jobsOverview(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "settings:read");
  const [latest, runs, queue, outbox] = await Promise.all([latestRuns(ctx.db, JOBS.map((j) => j.name)), listJobRuns(ctx.db, pageOf(sp)), outboxCounts(ctx.db), recentOutbox(ctx.db)]);
  return { jobs: JOBS.map((j) => ({ name: j.name, description: j.description, every: j.every, last: latest.get(j.name) ?? null })), runs, queue, outbox, schedulerConfigured: Boolean(ctx.env.JOBS_SECRET && ctx.env.JOBS_SECRET.trim().length >= 32) };
}

export async function configuration(ctx: ReadCtx): Promise<ConfigReport & { readiness: ReadinessReport }> {
  requirePermission(ctx.session, "settings:read");
  const [reachable, settings] = await Promise.all([com.pingDatabase(ctx.db), business.getBusinessSettings(ctx.db)]);
  const config = describeConfig(ctx.env, reachable);
  // What is still missing before ordering can be opened (admin/readiness.ts): states only, nothing supplied or invented.
  const readiness = launchReadiness({ config, sellerMissing: business.missingSellerDetails(settings), legalApproved: legalTextsApproved(), schedulerConfigured: Boolean(ctx.env.JOBS_SECRET && ctx.env.JOBS_SECRET.trim().length >= 32) });
  return { ...config, readiness };
}

export async function auditLog(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "audit:read");
  const filter: audit.AuditFilter = {
    adminId: idParam(sp, "admin"),
    action: one(sp, "action")?.slice(0, 100),
    entityType: one(sp, "entity")?.slice(0, 100),
    entityId: one(sp, "entityId")?.slice(0, 200),
    from: dateParam(sp, "from"),
    to: dateParam(sp, "to", true),
  };
  const [list, options] = await Promise.all([audit.listAudit(ctx.db, filter, pageOf(sp)), audit.auditFilterOptions(ctx.db)]);
  return { list, options, filter };
}

// ---------- discount codes ----------

export async function coupons(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "coupons:read");
  const filter = { q: searchText(sp), state: oneOf(sp, "state", ["active", "inactive", "expired", "scheduled"] as const) };
  return { list: await coupon.listCoupons(ctx.db, filter, pageOf(sp), ctx.now), filter };
}

export async function couponDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "coupons:read");
  const [c, history] = await Promise.all([coupon.getCoupon(ctx.db, id), requirePermissionQuiet(ctx.session, "audit:read") ? audit.recentAuditFor(ctx.db, "Coupon", id) : Promise.resolve(null)]);
  return c ? { ...c, history } : null;
}

/** Publishers and categories a discount code can be limited to. */
export async function couponFormOptions(ctx: ReadCtx) {
  requirePermission(ctx.session, "coupons:read");
  const o = await cat.catalogueOptions(ctx.db);
  return { publishers: o.publishers, categories: o.categories };
}

// ---------- support ----------

export async function supportTickets(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "support:read");
  const filter = {
    q: searchText(sp),
    status: oneOf(sp, "status", ["open", "answered", "closed"] as const),
    category: oneOf(sp, "category", supportRepo.TICKET_CATEGORIES),
    refund: oneOf(sp, "refund", ["pending"] as const),
  };
  return { list: await supportRepo.listTicketsForAdmin(ctx.db, filter, pageOf(sp)), filter };
}

export async function supportTicketDetail(ctx: ReadCtx, id: string) {
  requirePermission(ctx.session, "support:read");
  const t = await supportRepo.getTicketForAdmin(ctx.db, id);
  if (!t) return null;
  // What the refund decision needs: what remains refundable on the paid payment, and whether a key covered by the request was already shown.
  let refundable: { refundableCents: number; suggestedCents: number; revealed: boolean } | null = null;
  if (t.refundRequestDetail && t.orderInfo?.paidPaymentId) {
    const [payment, ledger, revealed] = await Promise.all([
      ctx.db.payment.findUniqueOrThrow({ where: { id: t.orderInfo.paidPaymentId }, select: { amountCents: true } }),
      ctx.db.refund.findMany({ where: { paymentId: t.orderInfo.paidPaymentId, status: { in: ["requested", "processing", "succeeded"] } }, select: { amountCents: true } }),
      ctx.db.licenceAssignment.count({ where: { revokedAt: null, inventory: { status: "delivered" }, orderItem: t.refundRequestDetail.orderItem ? { id: t.refundRequestDetail.orderItem.id } : { orderId: t.orderInfo.id } } }),
    ]);
    const left = payment.amountCents - ledger.reduce((s, r) => s + r.amountCents, 0);
    refundable = { refundableCents: Math.max(0, left), suggestedCents: Math.max(0, Math.min(left, t.refundRequestDetail.orderItem?.totalCents ?? left)), revealed: revealed > 0 };
  }
  const history = requirePermissionQuiet(ctx.session, "audit:read") ? await audit.recentAuditFor(ctx.db, "SupportTicket", id) : null;
  // A report that a licence key does not work: which key (row id and where it came from, never the key), and whether a replacement could be issued now.
  const licenceReport = t.licenceReport ? await getLicenceReportForTicket(ctx.db, id) : null;
  return { ...t, refundable, history, licenceReportDetail: licenceReport };
}

// ---------- business settings ----------

/** Admin > Storefront menus: the menus in force and whether they are custom. */
export async function navigationConfig(ctx: ReadCtx) {
  requirePermission(ctx.session, "settings:read");
  return getEffectiveNavigation(ctx.db);
}

export async function businessSettings(ctx: ReadCtx) {
  requirePermission(ctx.session, "settings:read");
  const settings = await business.getBusinessSettings(ctx.db);
  return { settings, missing: business.missingSellerDetails(settings) };
}

// ---------- reports ----------

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** from/to as YYYY-MM-DD (UTC, both inclusive). Default: the last 30 days including today. At most 366 days. */
export function reportRange(sp: SearchInput, now: Date): { from: Date; to: Date; fromDay: string; toDay: string } {
  const parse = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? new Date(`${v}T00:00:00Z`) : null);
  const today = new Date(`${isoDay(now)}T00:00:00Z`);
  let to = parse(one(sp, "to")) ?? today;
  let from = parse(one(sp, "from")) ?? new Date(to.getTime() - 29 * DAY);
  if (from > to) [from, to] = [to, from];
  if (to.getTime() - from.getTime() > 365 * DAY) from = new Date(to.getTime() - 365 * DAY);
  return { from, to: new Date(to.getTime() + DAY), fromDay: isoDay(from), toDay: isoDay(to) };
}

export async function salesReport(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "reports:read");
  const range = reportRange(sp, ctx.now);
  return { report: await reports.salesReport(ctx.db, { from: range.from, to: range.to }), range };
}

export async function salesCsv(ctx: ReadCtx, sp: SearchInput) {
  requirePermission(ctx.session, "reports:read");
  const range = reportRange(sp, ctx.now);
  return { csv: await reports.salesCsv(ctx.db, { from: range.from, to: range.to }), range };
}
