// The administrator API (everything under /api/admin). Every handler runs the shared gates from commerce/http.ts `route()` in this order:
//
//   method -> Origin (mutations) -> admin authentication -> permission -> strict body parsing -> operation
//
// The permission is declared on the route and enforced before the body is read, so a caller who may not use an
// endpoint learns nothing from it. The operation then re-checks the permission (queries.ts / the commands below call
// `requirePermission`), applies the business rules inside the repository's transaction and writes an audit record.
// A hidden button is never the authorization: every endpoint here answers 401 / 403 to a manual call.
//
// Responses: success { data, meta }, failure { error: { code, message } }. Nothing here returns a credential,
// a token, a licence key or an internal error message.

import { randomUUID } from "node:crypto";
import { requirePermission } from "../auth/authorization";
import type { AdminSession } from "../auth/types";
import { jsonError, jsonOk, pdfResponse, route, type ApiDeps, type Handler, type RouteContext, type RouteSpec } from "../commerce/http";
import { loadConfig } from "../commerce/config";
import { isId } from "../commerce/validation";
import { inviteAdministrator, type AccountCtx } from "../auth/adminAccount";
import * as lc from "../repositories/adminLifecycle";
import * as lic from "../repositories/adminLicences";
import * as pimp from "../repositories/adminProductImport";
import { checkMapping, inspect as inspectTable, parseRows, readTable, SpreadsheetError } from "./productImport";
import { parseImport, parseXlsxImport } from "./licenceImport";
import * as cat from "../repositories/adminCatalogue";
import * as images from "../repositories/adminImages";
import * as coupons from "../repositories/adminCoupons";
import * as support from "../repositories/support";
import * as business from "../repositories/business";
import * as navigation from "../repositories/navigation";
import { renderInvoicePdf } from "../invoices/pdf";
import { fail, isRecord, ok, unknownKeys, type Result } from "../commerce/validation";
import * as com from "../repositories/adminCommerce";
import { resolveByAdmin as resolveExceptionByAdmin } from "../repositories/opsExceptions";
import { retryDeadEmail } from "../repositories/emailOutbox";
import { sendWelcomeEmail } from "../repositories/orderEmails";
import { markFulfilledManually, saveFulfilmentNotes, startProcessing, type ManualFulfilmentOutcome } from "../repositories/manualFulfilment";
import { cancelOrder } from "../repositories/orderCancellation";
import { executeRefund, requestRefund, type RefundFailure, type RefundRow } from "../repositories/refunds";
import { releaseProviderCase } from "../repositories/providerCases";
import { decideLicenceReport, type DecideRefusal } from "../repositories/licenceReports";
import { providerForPayment } from "../commerce/providers";
import { AdminRuleError } from "./rules";
import * as sup from "../repositories/adminSupply";
import type { AuditActor } from "../repositories/adminAudit";
import type { Paged } from "./paging";
import * as parse from "./parse";
import * as q from "./queries";

type Ctx<T> = RouteContext<T>;
type Spec<T> = Omit<RouteSpec<T>, "auth" | "commerce">;

const CORRELATION_RE = /^[A-Za-z0-9._-]{8,100}$/;

export function buildAdminApi(deps: Partial<ApiDeps> = {}) {
  const env = () => deps.env ?? process.env;
  const r = <T = undefined>(spec: Spec<T>) => route<T>({ ...spec, auth: "admin", commerce: "open" }, deps);

  const requestId = (c: Ctx<unknown>) => {
    const given = c.request.headers.get("x-request-id");
    return given && CORRELATION_RE.test(given) ? given : randomUUID();
  };
  const admin = (c: Ctx<unknown>): AdminSession => c.session as AdminSession; // route() guarantees an admin session when auth is "admin"
  const read = (c: Ctx<unknown>): q.ReadCtx => ({ db: c.db, now: c.now, env: env(), session: admin(c) });
  const accountCtx = (c: Ctx<unknown>): AccountCtx => ({ db: c.db, now: c.now, email: c.email, env: env(), masterKey: c.config.encryptionKey, siteUrl: c.config.siteUrl, mfaRequired: c.config.adminMfaRequired });
  const sp = (c: Ctx<unknown>) => Object.fromEntries(new URL(c.request.url).searchParams) as Record<string, string>;

  const body = (c: Ctx<unknown>, data: unknown, meta: Record<string, unknown> = {}, status = 200, id = requestId(c)) => jsonOk({ data, meta: { requestId: id, ...meta } }, status);
  const pageMeta = (p: Paged<unknown>) => ({ total: p.total, page: p.page, pageSize: p.pageSize, pageCount: p.pageCount });
  const notFound = () => jsonError(404, "not_found");

  /** The acting administrator for an audit record. Built from the session, never from the request. */
  async function actorOf(c: Ctx<unknown>, correlationId: string): Promise<AuditActor | null> {
    const me = await q.loadMe(c.db, admin(c));
    return me ? { adminId: me.id, adminEmail: me.email, correlationId } : null;
  }

  /** A GET returning a page of rows. */
  const list = <R>(permission: RouteSpec<undefined>["permission"], fn: (c: q.ReadCtx, search: Record<string, string>) => Promise<{ list: Paged<R> }>): Handler =>
    r({ method: "GET", permission, run: async (c) => { const out = await fn(read(c), sp(c)); return body(c, out.list.items, pageMeta(out.list)); } });

  /** A mutation: parses the body (strictly, before anything runs), builds the actor, runs the command, answers with its result. */
  const mutate = <T>(method: "POST" | "PATCH" | "DELETE", permission: NonNullable<RouteSpec<T>["permission"]>, parser: ((b: unknown) => ReturnType<NonNullable<RouteSpec<T>["parse"]>>) | undefined, run: (c: Ctx<T>, actor: AuditActor, id: string | undefined) => Promise<unknown>, status = 200): Handler =>
    r<T>({
      method,
      permission,
      parse: parser as RouteSpec<T>["parse"],
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, permission);
        const id = c.params.id;
        if (c.params.id !== undefined && !isId(id)) return notFound();
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        return body(c, await run(c, actor, id), {}, status, rid);
      },
    });

  /** A GET for one record by id; 404 when it does not exist (the same answer as for an id that was never valid). */
  const detail = (permission: NonNullable<RouteSpec<undefined>["permission"]>, fn: (c: q.ReadCtx, id: string, search: Record<string, string>) => Promise<unknown>): Handler =>
    r({
      method: "GET",
      permission,
      run: async (c) => {
        const id = c.params.id;
        if (!isId(id)) return notFound();
        const out = await fn(read(c), id, sp(c));
        return out ? body(c, out) : notFound();
      },
    });

  return {
    // ---------- overview ----------
    dashboard: r({ method: "GET", permission: "dashboard:read", run: async (c) => { const d = await q.dashboard(read(c)); return body(c, { counts: d.counts, config: d.config, recentAudit: d.recentAudit, alerts: d.alerts, recentOrders: d.recentOrders, revenue: d.revenue }); } }),

    // ---------- discount codes ----------
    coupons: list("coupons:read", q.coupons),
    couponGet: detail("coupons:read", (c, id) => q.couponDetail(c, id)),
    couponPost: mutate("POST", "coupons:manage", (b) => coupons.parseCoupon(b, "create"), (c, actor) => coupons.createCoupon(c.db, actor, c.input as coupons.CouponInput), 201),
    couponPatch: mutate("PATCH", "coupons:manage", (b) => coupons.parseCoupon(b, "update"), (c, actor, id) => coupons.updateCoupon(c.db, actor, id!, c.input as coupons.CouponPatch)),
    couponDelete: mutate("DELETE", "coupons:manage", undefined, (c, actor, id) => coupons.deleteCoupon(c.db, actor, id!)),

    // ---------- business settings and invoices ----------
    settings: r({ method: "GET", permission: "settings:read", run: async (c) => body(c, await business.getBusinessSettings(c.db)) }),
    // Storefront menus (Admin > Storefront menus). The built-in menus stay the default; DELETE restores them.
    navigationGet: r({ method: "GET", permission: "settings:read", run: async (c) => body(c, await navigation.getEffectiveNavigation(c.db)) }),
    navigationPatch: r<{ menus: import("../../lib/navigation.config").NavItemConfig[] }>({
      method: "PATCH",
      permission: "settings:manage",
      maxBodyBytes: navigation.MAX_NAVIGATION_BYTES + 1000,
      parse: navigation.parseNavigationBody,
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, "settings:manage");
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        return body(c, await navigation.saveNavigation(c.db, actor, c.input.menus), {}, 200, rid);
      },
    }),
    navigationDelete: mutate("DELETE", "settings:manage", undefined, (c, actor) => navigation.resetNavigation(c.db, actor)),
    settingsPatch: mutate("PATCH", "settings:manage", business.parseSettingsPatch, (c, actor) => business.updateBusinessSettings(c.db, actor, c.input)),
    orderInvoiceGet: r({
      method: "GET",
      permission: "orders:read",
      run: async (c) => {
        const id = c.params.id;
        if (!isId(id)) return notFound();
        const doc = await business.getInvoiceDocument(c.db, id, null, c.now);
        return doc ? pdfResponse(await renderInvoicePdf(doc), `invoice-${doc.number}.pdf`) : jsonError(404, "not_found", "This order has not been paid, so it has no invoice.");
      },
    }),

    // ---------- reports ----------
    salesReport: r({ method: "GET", permission: "reports:read", run: async (c) => { const out = await q.salesReport(read(c), sp(c)); return body(c, out.report, { from: out.range.fromDay, to: out.range.toDay }); } }),
    salesCsv: r({
      method: "GET",
      permission: "reports:read",
      run: async (c) => {
        const out = await q.salesCsv(read(c), sp(c));
        return new Response(out.csv, { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="sales-${out.range.fromDay}-to-${out.range.toDay}.csv"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
      },
    }),

    // ---------- support ----------
    supportTickets: list("support:read", q.supportTickets),
    supportTicketGet: detail("support:read", (c, id) => q.supportTicketDetail(c, id)),
    supportReplyPost: mutate("POST", "support:manage", parseStaffReply, (c, actor, id) => support.staffReply(c.db, actor, { ticketId: id!, ...c.input, siteUrl: c.config.siteUrl, now: c.now }), 201),
    supportTicketPatch: mutate("PATCH", "support:manage", parseTicketStatus, (c, actor, id) => support.setTicketStatus(c.db, actor, { ticketId: id!, status: c.input.status, now: c.now })),
    /**
     * POST /api/admin/support/<ticket id>/licence-decision { confirm, decision: replace | invalidate | decline, note } (licences:manage and
     * support:manage). Decides a customer's report that a key does not work: see repositories/licenceReports.ts for what each decision does to
     * the key, the inventory and the order line. One transaction under the order lock; audited; the customer is told on the ticket and by email.
     */
    licenceReportDecisionPost: mutate("POST", "licences:manage", parse.parseLicenceReportDecision, async (c, actor, id) => {
      requirePermission(c.session, "support:manage");
      const report = await c.db.licenceReport.findUnique({ where: { ticketId: id! }, select: { id: true } });
      if (!report) throw new AdminRuleError("not_found", "This ticket has no licence report.");
      const out = await decideLicenceReport(c.db, actor, { reportId: report.id, decision: c.input.decision, note: c.input.note, replacementInventoryId: c.input.replacementInventoryId, siteUrl: c.config.siteUrl, now: c.now });
      if (!out.ok) throw new AdminRuleError(out.code === "not_found" ? "not_found" : "conflict", LICENCE_REPORT_REFUSAL[out.code]);
      return { id: report.id, status: out.status, replacementAssignmentId: out.replacementAssignmentId };
    }),
    /**
     * POST /api/admin/support/<id>/refund-decision { decision, note, amountCents?, revealedAcknowledged? }. Decline: support:manage.
     * Approve: refunds:process as well, and the refund goes through the SAME ledger as a refund from the order page (refundable amount,
     * line total, revealed-key policy), with an idempotency key derived from the request, so a repeated click cannot refund twice.
     */
    supportRefundDecisionPost: r<RefundDecisionBody>({
      method: "POST",
      permission: "support:manage",
      rateLimit: { name: "adminRefund", by: "session" },
      parse: parseRefundDecision,
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, "support:manage");
        const ticketId = c.params.id;
        if (!isId(ticketId)) return notFound();
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        const t = await q.supportTicketDetail(read(c), ticketId);
        if (!t || !t.refundRequestDetail) return notFound();
        if (t.refundRequestDetail.status !== "pending") return jsonError(409, "conflict", `This refund request was already ${t.refundRequestDetail.status}.`);
        let refundId: string | null = null;
        if (c.input.decision === "approve") {
          requirePermission(c.session, "refunds:process");
          const paymentId = t.orderInfo?.paidPaymentId;
          if (!paymentId) return jsonError(409, "conflict", "This order has no settled payment to refund.");
          const asked = await requestRefund(c.db, {
            paymentId, amountCents: c.input.amountCents!, reason: `Refund request ${t.number}`.slice(0, 200), orderItemId: t.refundRequestDetail.orderItem?.id ?? null,
            clientKey: `rr-${t.refundRequestDetail.id}`, actor, revealedPolicy: c.config.refundRevealedKeys, revealedAcknowledged: c.input.revealedAcknowledged, now: c.now,
          });
          if (!asked.ok) return refundRefusal(asked.code, asked.refundableCents);
          const provider = ((key: string) => providerForPayment(key, c.config, env()));
          // A repeated approval reuses the same refund (same ledger id, same provider idempotency key), so retrying can never pay twice.
          const sent = await executeRefund(c.db, asked.refund.id, provider, actor, c.now);
          if (!sent.ok) return jsonError(409, sent.code === "payment_on_hold" ? "payment_on_hold" : "conflict", executeRefusalText(sent.code));
          // Approve ONLY once the provider has accepted the refund. Anything else leaves the request pending, tells the customer nothing,
          // and keeps the failed refund in the ledger with its reason, to be retried by approving again.
          // "processing" without a provider reference is another request's call still in flight (it may yet fail): not accepted yet.
          const accepted = sent.refund.status === "succeeded" || (sent.refund.status === "processing" && sent.refund.providerRefundId !== null);
          if (!accepted && sent.refund.status === "processing") return jsonError(409, "refund_in_progress", "This refund is being sent to the payment provider by another request right now. Reload the ticket in a moment.");
          if (!accepted) {
            const why = REFUND_NOT_SENT[sent.refund.failureCode ?? ""] ?? "The payment provider did not accept the refund.";
            return jsonError(502, "refund_not_sent", `${why} The request is still pending and the customer has not been told anything. Approve again to retry the same refund; it cannot be paid twice.`);
          }
          refundId = sent.refund.id;
        }
        const out = await support.decideRefundRequest(c.db, actor, { ticketId, decision: c.input.decision, note: c.input.note, refundId, siteUrl: c.config.siteUrl, now: c.now });
        return body(c, out, {}, 200, rid);
      },
    }),

    // ---------- catalogue ----------
    products: list("catalogue:read", q.products),
    productPost: mutate("POST", "catalogue:write", parse.parseProductCreate, (c, actor) => cat.createProduct(c.db, actor, c.input), 201),
    productPromotePost: mutate("POST", "catalogue:approve", parse.parseConfirm, (c, actor, id) => cat.promoteProduct(c.db, actor, id!, c.input.confirm)),
    productDemotePost: mutate("POST", "catalogue:approve", parse.parseConfirm, (c, actor, id) => cat.demoteProduct(c.db, actor, id!, c.input.confirm)),
    ownStockPost: mutate("POST", "supplier:map", parse.parseOwnStock, (c, actor, id) => {
      requirePermission(c.session, "supplier:write"); // creating the internal supplier is a supplier write as well as a mapping
      return sup.setUpOwnStock(c.db, actor, id!, c.input);
    }, 201),
    productDuplicatePost: mutate("POST", "catalogue:write", undefined, (c, actor, id) => cat.duplicateProduct(c.db, actor, id!), 201),
    productGet: detail("catalogue:read", (c, id) => q.productDetail(c, id)),
    productPatch: mutate("PATCH", "catalogue:write", parse.parseProductPatch, (c, actor, id) => cat.updateProduct(c.db, actor, id!, c.input as cat.ProductPatch, { canApprove: canApprove(c.session) })),
    productPricePost: mutate("POST", "pricing:write", parse.parsePrice, (c, actor, id) => cat.setProductPrice(c.db, actor, id!, c.input, c.now)),
    // Product images (docs/IMAGES.md). Add carries the file as base64, like the key import, so it has its own body limit.
    productImagePost: r<images.ImageAdd>({
      method: "POST",
      permission: "catalogue:write",
      maxBodyBytes: 3_000_000,
      parse: images.parseImageAdd,
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, "catalogue:write");
        if (!isId(c.params.id)) return notFound();
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        return body(c, await images.addProductImage(c.db, actor, c.params.id, c.input, { canApprove: canApprove(c.session) }), {}, 201, rid);
      },
    }),
    productImagePatch: mutate("PATCH", "catalogue:write", images.parseImageEdit, (c, actor, id) => images.editProductImage(c.db, actor, id!, c.input, { canApprove: canApprove(c.session) })),
    productImageDelete: mutate("DELETE", "catalogue:write", images.parseImageRemove, (c, actor, id) => images.removeProductImage(c.db, actor, id!, c.input)),
    productAvailabilityPost: mutate("POST", "catalogue:write", parse.parseAvailability, (c, actor, id) => cat.setProductAvailability(c.db, actor, id!, c.input.availability)),

    families: list("catalogue:read", q.families),
    familyGet: detail("catalogue:read", (c, id) => q.familyDetail(c, id)),
    familyPatch: mutate("PATCH", "catalogue:write", parse.parseFamilyUpdate, (c, actor, id) => cat.updateFamily(c.db, actor, id!, c.input)),

    publishers: list("catalogue:read", q.publishers),
    publisherGet: detail("catalogue:read", (c, id) => q.publisherDetail(c, id)),
    publisherPost: mutate("POST", "catalogue:write", (b) => parse.parseNamed(b, "create"), (c, actor) => cat.createPublisher(c.db, actor, c.input as { slug: string; name: string; description: string | null }), 201),
    publisherPatch: mutate("PATCH", "catalogue:write", (b) => parse.parseNamed(b, "update"), (c, actor, id) => cat.updatePublisher(c.db, actor, id!, c.input)),
    publisherDelete: mutate("DELETE", "catalogue:delete", undefined, (c, actor, id) => cat.deletePublisher(c.db, actor, id!)),

    categories: list("catalogue:read", q.categories),
    categoryGet: detail("catalogue:read", (c, id) => q.categoryDetail(c, id)),
    categoryPost: mutate("POST", "catalogue:write", (b) => parse.parseNamed(b, "create"), (c, actor) => cat.createCategory(c.db, actor, c.input as { slug: string; name: string; description: string | null }), 201),
    categoryPatch: mutate("PATCH", "catalogue:write", (b) => parse.parseNamed(b, "update"), (c, actor, id) => cat.updateCategory(c.db, actor, id!, c.input)),
    categoryDelete: mutate("DELETE", "catalogue:delete", undefined, (c, actor, id) => cat.deleteCategory(c.db, actor, id!)),

    subcategories: list("catalogue:read", q.subcategories),
    subcategoryPost: mutate("POST", "catalogue:write", (b) => parse.parseSubcategory(b, "create"), (c, actor) => cat.createSubcategory(c.db, actor, c.input as { categoryId: string; slug: string; name: string }), 201),
    subcategoryPatch: mutate("PATCH", "catalogue:write", (b) => parse.parseSubcategory(b, "update"), (c, actor, id) => cat.updateSubcategory(c.db, actor, id!, c.input as { name: string })),
    subcategoryDelete: mutate("DELETE", "catalogue:delete", undefined, (c, actor, id) => cat.deleteSubcategory(c.db, actor, id!)),

    // Bulk product import: inspect (headers and a suggested mapping), preview (validate everything, store nothing) and commit
    // (re-validate against the database as it is now, then create every valid product, its price and its audit entries in one
    // transaction). The file is read here; nothing from it is stored except the counts, the file name and the mapping.
    productImportPost: r<parse.ProductImportBody>({
      method: "POST",
      permission: "catalogue:write",
      maxBodyBytes: 3_900_000,
      parse: parse.parseProductImport,
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, "catalogue:write");
        const input = c.input;
        let table;
        try {
          table = readTable(input.format, input.format === "csv" ? { text: input.content } : { bytes: Buffer.from(input.contentBase64 ?? "", "base64") });
        } catch (e) {
          if (e instanceof SpreadsheetError) return jsonError(400, "invalid_file", e.message);
          throw e;
        }
        if (input.mode === "inspect") return body(c, inspectTable(table), {}, 200, rid);
        const checked = checkMapping(table, input.mapping);
        if (checked.problems.length) return jsonError(400, "invalid_mapping", undefined, checked.problems);
        const results = parseRows(table, checked.mapping);
        // A price is a pricing decision: it needs the permission the price form needs, for the whole file.
        if (results.some((x) => x.row?.price)) requirePermission(c.session, "pricing:write");
        const plan = await pimp.planProductImport(c.db, results);
        if (input.mode === "preview") {
          return body(c, {
            counts: plan.counts,
            mapping: checked.mapping,
            ignoredColumns: table.headers.filter((h) => h !== "" && !Object.values(checked.mapping).includes(h)),
            problems: plan.rows.filter((x) => x.outcome !== "ready").slice(0, 200),
            sample: plan.rows.filter((x) => x.outcome === "ready").slice(0, 20),
          }, {}, 200, rid);
        }
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        return body(c, await pimp.commitProductImport(c.db, actor, plan, { acceptSkipped: input.acceptSkipped, format: input.format, sourceName: input.sourceName ?? null, mapping: checked.mapping, now: c.now }), {}, 201, rid);
      },
    }),
    productImports: list("catalogue:read", q.productImports),
    productImportGet: detail("catalogue:read", (c, id) => q.productImportDetail(c, id)),
    productImportRollbackPost: mutate("POST", "catalogue:delete", parse.parseConfirmedReason, (c, actor, id) => pimp.rollbackProductImport(c.db, actor, id!, c.input.reason, c.now)),

    // ---------- pricing and availability ----------
    pricing: list("pricing:read", q.pricing),
    availability: list("catalogue:read", q.availability),

    // ---------- supply ----------
    suppliers: list("supplier:read", q.suppliers),
    supplierGet: detail("supplier:read", (c, id, s) => q.supplierDetail(c, id, s)),
    supplierPost: mutate("POST", "supplier:write", parse.parseSupplierCreate, (c, actor) => sup.createSupplier(c.db, actor, c.input), 201),
    supplierPatch: mutate("PATCH", "supplier:write", parse.parseSupplierUpdate, (c, actor, id) => sup.updateSupplier(c.db, actor, id!, c.input)),

    mappings: list("supplier:read", q.mappings),
    mappingGet: detail("supplier:read", (c, id) => q.mappingDetail(c, id)),
    mappingPost: mutate("POST", "supplier:map", parse.parseMappingCreate, (c, actor) => sup.saveMapping(c.db, actor, c.input), 201),
    mappingPatch: mutate("PATCH", "supplier:map", parse.parseMappingUpdate, (c, actor, id) => sup.updateMapping(c.db, actor, id!, c.input)),
    mappingCostPost: mutate("POST", "pricing:write", parse.parseCost, (c, actor, id) => sup.addMappingCost(c.db, actor, id!, c.input, c.now), 201),

    // ---------- customers, orders, payments, licences (read-only except the customer status) ----------
    customers: list("customers:read", q.customers),
    customerGet: detail("customers:read", (c, id) => q.customerDetail(c, id)),
    customerPatch: mutate("PATCH", "customers:manage", parse.parseCustomerStatus, (c, actor, id) => com.setCustomerStatus(c.db, actor, id!, c.input.status, c.now)),
    orders: list("orders:read", q.orders),
    orderGet: detail("orders:read", (c, id) => q.orderDetail(c, id)),
    // The operations exceptions queue (docs/JOBS.md, docs/CHECKOUT.md): problems that need a person. Resolving needs a reason and is audited.
    exceptions: list("orders:read", q.exceptions),
    exceptionResolvePost: mutate("POST", "orders:manage", parse.parseConfirmedReason, async (c, actor, id) => {
      const out = await resolveExceptionByAdmin(c.db, actor, id!, c.input.reason, c.now);
      if (out === "not_found") throw new AdminRuleError("not_found", "Exception was not found.");
      return { id, status: "resolved", already: out === "already" };
    }),
    // Sends a dead (permanently failed) email again: one more attempt, due now. Needs confirm + reason; closes its exception; audited.
    emailRetryPost: mutate("POST", "orders:manage", parse.parseConfirmedReason, async (c, actor, id) => {
      const out = await retryDeadEmail(c.db, actor, id!, c.input.reason, c.now);
      if (out === "not_found") throw new AdminRuleError("not_found", "Email was not found.");
      if (out === "not_dead") throw new AdminRuleError("conflict", "This email is not in the failed state: it was already sent, is waiting, or was sent again.");
      return { id, status: "pending" };
    }),
    // Staff queue the welcome email of a PAID order (its own stage, separate from the payment receipt and the licence email). Needs confirm + reason;
    // audited; idempotent (a second request queues nothing). It assigns nothing: choosing the key and approving is a different action.
    welcomeEmailPost: mutate("POST", "orders:manage", parse.parseConfirmedReason, async (c, actor, id) => {
      const out = await sendWelcomeEmail(c.db, actor, id!, c.input.reason, c.now, c.config.siteUrl);
      if (out.ok) return { id, status: out.stage.status, already: out.already };
      if (out.code === "order_not_found") throw new AdminRuleError("not_found", "Order was not found.");
      if (out.code === "no_recipient") throw new AdminRuleError("conflict", "The order has no customer email address.");
      throw new AdminRuleError("conflict", "Only a paid order can be welcomed.");
    }),
    // MANUAL FULFILMENT without stored keys: the team delivers the licence by email themselves, then records it here (note / processing / fulfil).
    // orders:manage only; audited; "fulfil" needs confirm and an explicit activation answer; never automatic, never sends or stores a key.
    manualFulfilmentPost: mutate("POST", "orders:manage", parse.parseManualFulfilment, async (c, actor, id) => {
      const i = c.input;
      const out: ManualFulfilmentOutcome =
        i.action === "fulfil" ? await markFulfilledManually(c.db, actor, id!, { note: i.note, activationRequired: i.activationRequired === true }, c.now, c.config.siteUrl)
        : i.action === "processing" ? await startProcessing(c.db, actor, id!, c.now)
        : await saveFulfilmentNotes(c.db, actor, id!, { note: i.note, activationRequired: i.activationRequired }, c.now);
      if (out.ok) return { id, status: out.status, fulfilmentStatus: out.fulfilmentStatus, already: out.already };
      if (out.code === "order_not_found") throw new AdminRuleError("not_found", "Order was not found.");
      throw new AdminRuleError("conflict", out.code === "unpaid" ? "Only an order whose payment is confirmed can be worked on." : `This order cannot be changed now${out.message ? ` (${out.message})` : ""}.`);
    }),
    // Cancels an unpaid order (the same service and rules as the customer's own cancel). Needs a confirm and a reason; audited.
    orderCancelPost: mutate("POST", "orders:cancel", parse.parseConfirmedReason, async (c, actor, id) => {
      const out = await cancelOrder(c.db, { orderId: id!, actor: { kind: "admin", audit: actor }, reason: c.input.reason, now: c.now });
      if (out.ok) return { id: out.order.id, status: out.order.status, already: out.already };
      if (out.code === "not_found") throw new AdminRuleError("not_found", "Order was not found.");
      throw new AdminRuleError("conflict", ADMIN_CANCEL_TEXT[out.reason]);
    }),
    /**
     * POST /api/admin/payments/<id>/refunds (refunds:process, super_admin by default): refund part or all of a settled payment.
     * Needs confirm, a reason, a whole number of cents and an Idempotency-Key. The server decides what is refundable (payment minus
     * every requested, processing or succeeded refund) under the order lock; the amount shown in the UI is only a hint. The refund is
     * then handed to the payment provider: it is "processing" until the provider confirms, or "failed" (for example
     * provider_not_configured). It is never reported as succeeded unless the provider said so.
     */
    refundPost: r<parse.RefundBody>({
      method: "POST",
      permission: "refunds:process",
      rateLimit: { name: "adminRefund", by: "session" },
      parse: parse.parseRefundRequest,
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, "refunds:process");
        const paymentId = c.params.id;
        if (!isId(paymentId)) return notFound();
        const key = c.request.headers.get("idempotency-key");
        if (!key || !REFUND_KEY_RE.test(key)) return jsonError(400, "invalid_request", undefined, ["Idempotency-Key header is required (8 to 128 letters, digits, - or _)"]);
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        const asked = await requestRefund(c.db, { paymentId, amountCents: c.input.amountCents, reason: c.input.reason, orderItemId: c.input.orderItemId, clientKey: key, actor, revealedPolicy: c.config.refundRevealedKeys, revealedAcknowledged: c.input.revealedAcknowledged, now: c.now });
        if (!asked.ok) return refundRefusal(asked.code, asked.refundableCents);
        const provider = ((key: string) => providerForPayment(key, c.config, env()));
        const sent = await executeRefund(c.db, asked.refund.id, provider, actor, c.now);
        // A hold that appeared between the request and the send: the refund stays "requested" (nothing reached the provider) and the caller is told.
        if (!sent.ok && sent.code === "payment_on_hold") return jsonError(409, "payment_on_hold", `${REFUND_REFUSAL.payment_on_hold.text} The refund was recorded as "requested" (${asked.refund.id}) and was not sent; once the hold is released, send it with Retry.`);
        const refund = sent.ok ? sent.refund : asked.refund;
        return body(c, refundView(refund), {}, asked.created ? 201 : 200, rid);
      },
    }),
    /** POST /api/admin/refunds/<id>/retry (refunds:process): send a FAILED refund to the provider again (same provider idempotency key). */
    refundRetryPost: mutate("POST", "refunds:process", parse.parseConfirmedReason, async (c, actor, id) => {
      const provider = ((key: string) => providerForPayment(key, c.config, env()));
      const out = await executeRefund(c.db, id!, provider, actor, c.now);
      if (out.ok) return refundView(out.refund);
      if (out.code === "refund_not_found") throw new AdminRuleError("not_found", "Refund was not found.");
      throw new AdminRuleError("conflict", executeRefusalText(out.code));
    }),
    // Refunds and disputes at the provider that Tresbizz did not make (docs/PAYMENTS-STRIPE.md, "Refunds and disputes made outside Tresbizz").
    // Listing needs payments:read. Releasing a hold changes no order, licence or refund record: it needs refunds:process, a confirm and a reason, and is audited.
    providerCases: list("payments:read", q.providerCases),
    providerCaseReleasePost: mutate("POST", "refunds:process", parse.parseConfirmedReason, async (c, actor, id) => {
      const out = await releaseProviderCase(c.db, actor, id!, c.input.reason, c.now);
      if (!out.ok) throw new AdminRuleError("not_found", "Case was not found.");
      return { id, status: "resolved", already: out.already, paymentId: out.case.paymentId, holdReleased: out.case.holdsPayment };
    }),
    payments: list("payments:read", q.payments),
    licences: list("licences:read", q.licences),
    // Bulk key import: preview shows what would happen (keys masked), commit re-checks and inserts atomically. Keys are
    // encrypted before anything is stored and appear nowhere in the response, the audit record or a log line.
    licenceImport: r<parse.LicenceImportBody>({
      method: "POST",
      permission: "licences:manage",
      maxBodyBytes: 3_900_000, // an .xlsx travels as base64 (up to 2.9 MB of it); CSV / TXT text is capped at 1 MB by the parser
      parse: parse.parseLicenceImport,
      run: async (c) => {
        const rid = requestId(c);
        requirePermission(c.session, "licences:manage");
        const encryptionKey = loadConfig(env()).encryptionKey;
        if (!encryptionKey) return jsonError(503, "encryption_not_configured", "Licence keys cannot be stored until ENCRYPTION_KEY is configured.");
        const input = c.input;
        const parsed = input.format === "xlsx" ? parseXlsxImport(Buffer.from(input.contentBase64 ?? "", "base64"), input.product) : parseImport(input.content, input.format, input.product);
        if (parsed.fatal) return jsonError(400, "invalid_request", undefined, [parsed.fatal]);
        const plan = await lic.planImport(c.db, parsed, encryptionKey, { defaultExpiryRef: input.purchaseReference, now: c.now });
        if (input.mode === "preview") return body(c, { counts: plan.counts, rows: plan.rows.filter((x) => x.outcome !== "ready").slice(0, 200), readySample: plan.rows.filter((x) => x.outcome === "ready").slice(0, 20) }, {}, 200, rid);
        const actor = await actorOf(c, rid);
        if (!actor) return jsonError(403, "forbidden", "You do not have permission to perform this action.");
        return body(c, await lic.commitImport(c.db, actor, plan, { acceptSkipped: input.acceptSkipped, batch: { purchaseReference: input.purchaseReference, acquisitionCostCents: input.acquisitionCostCents, currency: input.currency, sourceName: input.sourceName } }), {}, 201, rid);
      },
    }),
    licenceBatches: list("licences:read", q.licenceBatches),
    licenceBatchGet: detail("licences:read", (c, id) => q.licenceBatchDetail(c, id)),
    licenceGet: detail("licences:read", (c, id) => q.licenceDetail(c, id)),
    // Takes one untouched key out of circulation (available -> invalid). Needs an explicit confirm and a reason; audited.
    licenceDisablePost: mutate("POST", "licences:manage", parse.parseLicenceDisable, (c, actor, id) => lic.disableLicence(c.db, actor, id!, c.input.reason)),
    // Records, corrects or clears one key's supplier-confirmed expiry (rule D-10). Needs a confirm, the supplier's reference and a reason; audited.
    licenceExpiryPost: mutate("POST", "licences:manage", parse.parseLicenceExpiry, (c, actor, id) => lic.setLicenceExpiry(c.db, actor, id!, c.input)),
    // Takes every UNSOLD key of one import batch out of circulation (available -> invalid); reserved and sold keys are counted, not touched.
    // Needs an explicit confirm and a reason; one audit row with the counts. Repeating it withdraws nothing more.
    licenceBatchWithdrawPost: mutate("POST", "licences:manage", parse.parseConfirmedReason, (c, actor, id) => lic.withdrawBatch(c.db, actor, id!, c.input.reason)),
    assignments: list("licences:read", q.assignments),

    // ---------- system ----------
    adminUsers: list("admins:read", q.adminUsers),
    adminUserPatch: mutate("PATCH", "admins:manage", parse.parseAdminUserChange, (c, actor, id) => com.changeAdminUser(c.db, actor, id!, c.input, c.now)),
    // Two-step verification recovery for ANOTHER administrator who lost their device and recovery codes. Needs a confirm and a reason;
    // removes their secret and recovery codes, ends their sessions, audited. They enrol again at their next sign-in.
    adminMfaResetPost: mutate("POST", "admins:manage", parse.parseConfirmedReason, (c, actor, id) => lc.resetMfaOfAdmin(c.db, actor, id!, c.input.reason, c.now)),
    // Invitations: the inviter chooses the role. The link is emailed, or (no provider configured) returned ONCE for manual hand-over.
    invitations: list("admins:read", q.invitations),
    adminInvitePost: mutate("POST", "admins:manage", parse.parseInvite, (c, actor) => inviteAdministrator(accountCtx(c), actor, c.input), 201),
    adminInviteDelete: mutate("DELETE", "admins:manage", undefined, (c, actor, id) => lc.revokeInvitation(c.db, actor, id!, c.now)),
    configuration: r({ method: "GET", permission: "settings:read", run: async (c) => body(c, await q.configuration(read(c))) }),
    audit: list("audit:read", q.auditLog),
  };
}

const REFUND_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** Why a decision on a licence report was refused, in words for the administrator. Nothing was changed in any of these cases. */
const LICENCE_REPORT_REFUSAL: Record<DecideRefusal, string> = {
  not_found: "This ticket has no licence report.",
  already_decided: "This report was already decided (or withdrawn by the customer). Reload the ticket.",
  key_not_live: "The reported key is no longer a live key on this order (it was already withdrawn or replaced). Only a decline can still be recorded.",
  order_not_active: "The order was refunded, cancelled or failed, so no key is held on it any more. Only a decline can still be recorded.",
  replacement_not_chosen: "Choose the replacement key yourself: a replacement is never picked automatically (manual fulfilment). Nothing was changed.",
  replacement_not_usable: "The key you chose cannot be used as a replacement (it is not in stock, belongs to another product, has expired, or is held for another order). Nothing was changed: choose another key. To withdraw the key without a replacement, choose \"invalidate\".",
  payment_on_hold: "This order's payment has an open refund or dispute case at the payment provider, so a replacement key is not issued until that case is released (Exceptions > Provider cases). Decline, or invalidate without replacement, is still possible.",
};

// ---------- support bodies ----------

const NO_CONTROL_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const TICKET_STATUSES = ["open", "answered", "closed"] as const;

function parseStaffReply(b: unknown): Result<{ body: string; internal: boolean; status?: support.TicketStatus }> {
  if (!isRecord(b)) return fail("body must be a JSON object");
  const errors = unknownKeys(b, ["body", "internal", "status"]);
  if (typeof b.body !== "string" || !b.body.trim() || b.body.length > 5000 || NO_CONTROL_TEXT.test(b.body)) errors.push("body must be text of 1 to 5000 characters");
  if (b.internal !== undefined && typeof b.internal !== "boolean") errors.push("internal must be true or false");
  if (b.status !== undefined && !(TICKET_STATUSES as readonly unknown[]).includes(b.status)) errors.push("status must be open, answered or closed");
  return errors.length ? fail(...errors) : ok({ body: (b.body as string).trim(), internal: b.internal === true, ...(b.status ? { status: b.status as support.TicketStatus } : {}) });
}

function parseTicketStatus(b: unknown): Result<{ status: support.TicketStatus }> {
  if (!isRecord(b)) return fail("body must be a JSON object");
  const errors = unknownKeys(b, ["status"]);
  if (!(TICKET_STATUSES as readonly unknown[]).includes(b.status)) errors.push("status must be open, answered or closed");
  return errors.length ? fail(...errors) : ok({ status: b.status as support.TicketStatus });
}

interface RefundDecisionBody { decision: "approve" | "decline"; note: string; amountCents: number | null; revealedAcknowledged: boolean }
function parseRefundDecision(b: unknown): Result<RefundDecisionBody> {
  if (!isRecord(b)) return fail("body must be a JSON object");
  const errors = unknownKeys(b, ["decision", "note", "amountCents", "revealedAcknowledged"]);
  if (b.decision !== "approve" && b.decision !== "decline") errors.push("decision must be approve or decline");
  if (typeof b.note !== "string" || b.note.trim().length < 5 || b.note.length > 2000 || NO_CONTROL_TEXT.test(b.note)) errors.push("note must be text of 5 to 2000 characters");
  if (b.decision === "approve" && (typeof b.amountCents !== "number" || !Number.isSafeInteger(b.amountCents) || b.amountCents <= 0)) errors.push("amountCents must be a positive whole number of cents");
  if (b.revealedAcknowledged !== undefined && typeof b.revealedAcknowledged !== "boolean") errors.push("revealedAcknowledged must be true or false");
  return errors.length ? fail(...errors) : ok({ decision: b.decision as "approve" | "decline", note: (b.note as string).trim(), amountCents: typeof b.amountCents === "number" ? b.amountCents : null, revealedAcknowledged: b.revealedAcknowledged === true });
}

/** Why a refund handed to the provider was not accepted (Refund.failureCode), in words for the administrator. */
const REFUND_NOT_SENT: Record<string, string> = {
  provider_not_configured: "No payment provider able to refund this payment is configured, so nothing was sent.",
  provider_rejected: "The payment provider refused the refund.",
  provider_timeout: "The payment provider did not answer in time, so it is not known whether the refund went through.",
  provider_error: "The payment provider could not be reached or returned an error, so it is not known whether the refund went through.",
};

const REFUND_REFUSAL: Record<RefundFailure, { status: number; text: string }> = {
  refund_outcome_unknown: { status: 409, text: "An earlier refund on this payment did not get a clear answer from the payment provider. Retry that refund first (it cannot be paid twice); a new one could refund the same money again." },
  payment_not_found: { status: 404, text: "Payment was not found." },
  payment_not_refundable: { status: 409, text: "This payment is not settled, or has been refunded in full, so nothing can be refunded." },
  invalid_amount: { status: 422, text: "The amount must be a positive whole number of cents." },
  exceeds_refundable: { status: 409, text: "The amount is more than what remains refundable on this payment." },
  invalid_item: { status: 422, text: "That item does not belong to this order." },
  exceeds_line_total: { status: 409, text: "The amount is more than what remains refundable on that item." },
  licence_revealed: { status: 409, text: "The customer has already been shown a licence key covered by this refund. Refunding a revealed key needs the client's policy decision, which has not been enabled." },
  revealed_ack_required: { status: 409, text: "A licence key covered by this refund has already been shown to the customer. Tick the acknowledgement to refund it." },
  payment_on_hold: { status: 409, text: "Refunds on this payment are on hold: the payment provider reports a refund or dispute that Tresbizz has not reconciled. Review it under Exceptions > Provider cases, check the payment at the provider, and release the hold there once the ledger and the provider agree. Nothing was sent to the provider." },
};

/** Why an existing refund could not be (re)sent, in words for the administrator. */
function executeRefusalText(code: "refund_not_found" | "refund_not_executable" | "exceeds_refundable" | "payment_on_hold"): string {
  if (code === "payment_on_hold") return REFUND_REFUSAL.payment_on_hold.text;
  return code === "exceeds_refundable" ? "The payment no longer has room for this refund." : "This refund can no longer be sent: the payment is not in a refundable state.";
}

/** What an administrator sees of a refund: no provider secrets exist here, and the provider reference is theirs to see. */
function refundView(r: RefundRow) {
  return { id: r.id, paymentId: r.paymentId, orderId: r.orderId, orderItemId: r.orderItemId, amountCents: r.amountCents, currency: r.currency, reason: r.reason, status: r.status, providerRefundId: r.providerRefundId, failureCode: r.failureCode, attempts: r.attempts, createdAt: r.createdAt, completedAt: r.completedAt };
}

function refundRefusal(code: RefundFailure, refundableCents: number | undefined): Response {
  const r = REFUND_REFUSAL[code];
  return jsonError(r.status, code, r.text, refundableCents === undefined ? undefined : [`refundableCents: ${refundableCents}`]);
}

const ADMIN_CANCEL_TEXT = {
  order_paid: "This order is paid and cannot be cancelled. Use the refund process.",
  payment_in_progress: "A payment is in progress for this order. It cannot be cancelled until that payment has failed or been settled.",
  order_in_fulfilment: "This order is being fulfilled and cannot be cancelled.",
  order_closed: "This order is already closed and cannot be cancelled.",
} as const;

/** Activating a product is an approval: it needs its own permission on top of catalogue:write. */
function canApprove(session: RouteContext<unknown>["session"]): boolean {
  try {
    requirePermission(session, "catalogue:approve");
    return true;
  } catch {
    return false;
  }
}

export type AdminApi = ReturnType<typeof buildAdminApi>;
