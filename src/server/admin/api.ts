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
import { jsonError, jsonOk, route, type ApiDeps, type Handler, type RouteContext, type RouteSpec } from "../commerce/http";
import { loadConfig } from "../commerce/config";
import { isId } from "../commerce/validation";
import * as lic from "../repositories/adminLicences";
import * as pimp from "../repositories/adminProductImport";
import { checkMapping, inspect as inspectTable, parseRows, readTable, SpreadsheetError } from "./productImport";
import { parseImport, parseXlsxImport } from "./licenceImport";
import * as cat from "../repositories/adminCatalogue";
import * as com from "../repositories/adminCommerce";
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
        const plan = await lic.planImport(c.db, parsed, encryptionKey);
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
    assignments: list("licences:read", q.assignments),

    // ---------- system ----------
    adminUsers: list("admins:read", q.adminUsers),
    adminUserPatch: mutate("PATCH", "admins:manage", parse.parseAdminUserChange, (c, actor, id) => com.changeAdminUser(c.db, actor, id!, c.input, c.now)),
    configuration: r({ method: "GET", permission: "settings:read", run: async (c) => body(c, await q.configuration(read(c))) }),
    audit: list("audit:read", q.auditLog),
  };
}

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
