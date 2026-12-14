// The administrator API and its repositories, driven through the REAL route handlers against a real PostgreSQL.
// Requests are authenticated only by a session cookie issued by the administrator sign-in endpoint, exactly as in
// production; no test authenticator is injected. Commerce stays OFF throughout. The data is synthetic and lives
// only in the throw-away test database.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client";
import { createAdminAccount } from "../auth/admin";
import { MemoryEmailSender } from "../auth/email";
import { registerAccount } from "../auth/customer";
import { ROLE_PERMISSIONS } from "../auth/permissions";
import { PERMISSIONS, type Permission } from "../auth/types";
import { listProducts } from "../repositories/adminCatalogue";
import { listCustomers, listLicences, listOrders } from "../repositories/adminCommerce";
import { listPricing } from "../repositories/adminSupply";
import { stockLicenceKey } from "../repositories/licences";
import { setLogSink } from "../logger";
import { buildAuthHandlers } from "../services/authHandlers";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createVariant, ENABLED_ENV, NOW, realAuthDeps, SITE, TEST_KEY } from "../testing/fixtures";
import { buildAdminApi } from "./api";

type Env = Record<string, string | undefined>;
const OFF_ENV: Env = { ...ENABLED_ENV, COMMERCE_ENABLED: "false" };
let t: TestDatabase;
const logs: string[] = [];

before(async () => {
  t = await startTestDatabase();
  setLogSink((line) => logs.push(line));
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  logs.length = 0;
});

const api = (env: Env = OFF_ENV) => buildAdminApi(realAuthDeps(t.db, { env, now: () => NOW, email: new MemoryEmailSender() }));
const auth = (env: Env = OFF_ENV) => buildAuthHandlers(realAuthDeps(t.db, { env, now: () => NOW, email: new MemoryEmailSender() }));
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (r: Request, c?: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** A browser: a cookie jar over the real handlers. */
class Client {
  jar = new Map<string, string>();
  readonly handlers: ReturnType<typeof api>;
  constructor(handlers = api()) {
    this.handlers = handlers;
  }
  async send(handler: Handler, method: string, path: string, o: { body?: unknown; params?: Record<string, string>; origin?: string | null; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = {
      ...(o.origin === null || method === "GET" ? {} : { origin: o.origin ?? SITE }),
      ...(o.body !== undefined && method !== "GET" ? { "content-type": "application/json" } : {}),
      ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
      ...o.headers,
    };
    const res = await handler(new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined || method === "GET" ? undefined : JSON.stringify(o.body) }), o.params ? { params: Promise.resolve(o.params) } : undefined);
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split("; ");
      const eq = pair.indexOf("=");
      if (pair.slice(eq + 1) === "" || attrs.includes("Max-Age=0")) this.jar.delete(pair.slice(0, eq));
      else this.jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return res;
  }
}

const PASSWORD = "an admin passphrase here";
async function makeAdmin(email: string, role: "admin" | "super_admin") {
  const out = await createAdminAccount({ db: t.db, now: NOW }, { email, name: `Test ${role}`, password: PASSWORD, role });
  assert.equal(out.ok, true, JSON.stringify(out));
  return (out as { admin: { id: string } }).admin.id;
}
async function signIn(email: string, role: "admin" | "super_admin", handlers = api()) {
  const id = await makeAdmin(email, role);
  const c = new Client(handlers);
  const res = await c.send(auth().adminLogin, "POST", "/api/admin/auth/login", { body: { email, password: PASSWORD } });
  assert.equal(res.status, 200);
  return { c, id };
}
const staff = () => signIn("staff@example.test", "admin");
const root = () => signIn("root@example.test", "super_admin");

async function signedInCustomer() {
  await registerAccount({ db: t.db, now: NOW, email: new MemoryEmailSender() }, { email: "shopper@example.test", name: "Shopper", password: "a customer passphrase here" });
  const c = new Client();
  const res = await c.send(auth().login, "POST", "/api/auth/login", { body: { email: "shopper@example.test", password: "a customer passphrase here" } });
  assert.equal(res.status, 200);
  return c;
}

const audit = (action?: string) => t.db.adminAuditLog.findMany({ where: action ? { action } : {}, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const ref = (key: string) => createVariant(t.db, { key, origin: "reference", status: "inactive", availability: "unknown", priceCents: null, supplier: "none" });

// =============================== authentication and authorization ===============================

interface Endpoint {
  handler: keyof ReturnType<typeof api>;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  permission: Permission;
  body?: unknown;
  id?: string;
}
const E: Endpoint[] = [
  { handler: "dashboard", method: "GET", path: "/api/admin/dashboard", permission: "dashboard:read" },
  { handler: "products", method: "GET", path: "/api/admin/products", permission: "catalogue:read" },
  { handler: "productGet", method: "GET", path: "/api/admin/products/p1", permission: "catalogue:read", id: "p1" },
  { handler: "productPost", method: "POST", path: "/api/admin/products", permission: "catalogue:write", body: { name: "N", slug: "n-product", publisherId: "p1", categoryId: "c1" } },
  { handler: "productDuplicatePost", method: "POST", path: "/api/admin/products/p1/duplicate", permission: "catalogue:write", id: "p1", body: {} },
  { handler: "productPromotePost", method: "POST", path: "/api/admin/products/p1/promote", permission: "catalogue:approve", id: "p1", body: { confirm: "x" } },
  { handler: "productDemotePost", method: "POST", path: "/api/admin/products/p1/demote", permission: "catalogue:approve", id: "p1", body: { confirm: "x" } },
  { handler: "ownStockPost", method: "POST", path: "/api/admin/products/p1/own-stock", permission: "supplier:map", id: "p1", body: { attestation: true } },
  { handler: "productPatch", method: "PATCH", path: "/api/admin/products/p1", permission: "catalogue:write", id: "p1", body: { name: "X" } },
  { handler: "productPricePost", method: "POST", path: "/api/admin/products/p1/price", permission: "pricing:write", id: "p1", body: { currency: "EUR", referencePriceCents: 100, taxInclusive: false } },
  { handler: "productAvailabilityPost", method: "POST", path: "/api/admin/products/p1/availability", permission: "catalogue:write", id: "p1", body: { availability: "unknown" } },
  { handler: "families", method: "GET", path: "/api/admin/families", permission: "catalogue:read" },
  { handler: "familyGet", method: "GET", path: "/api/admin/families/f1", permission: "catalogue:read", id: "f1" },
  { handler: "familyPatch", method: "PATCH", path: "/api/admin/families/f1", permission: "catalogue:write", id: "f1", body: { categoryId: "c1" } },
  { handler: "publishers", method: "GET", path: "/api/admin/publishers", permission: "catalogue:read" },
  { handler: "publisherGet", method: "GET", path: "/api/admin/publishers/x1", permission: "catalogue:read", id: "x1" },
  { handler: "publisherPost", method: "POST", path: "/api/admin/publishers", permission: "catalogue:write", body: { slug: "pub", name: "Pub" } },
  { handler: "publisherPatch", method: "PATCH", path: "/api/admin/publishers/x1", permission: "catalogue:write", id: "x1", body: { name: "N" } },
  { handler: "publisherDelete", method: "DELETE", path: "/api/admin/publishers/x1", permission: "catalogue:delete", id: "x1" },
  { handler: "categories", method: "GET", path: "/api/admin/categories", permission: "catalogue:read" },
  { handler: "categoryGet", method: "GET", path: "/api/admin/categories/x1", permission: "catalogue:read", id: "x1" },
  { handler: "categoryPost", method: "POST", path: "/api/admin/categories", permission: "catalogue:write", body: { slug: "cat", name: "Cat" } },
  { handler: "categoryPatch", method: "PATCH", path: "/api/admin/categories/x1", permission: "catalogue:write", id: "x1", body: { name: "N" } },
  { handler: "categoryDelete", method: "DELETE", path: "/api/admin/categories/x1", permission: "catalogue:delete", id: "x1" },
  { handler: "subcategories", method: "GET", path: "/api/admin/subcategories", permission: "catalogue:read" },
  { handler: "subcategoryPost", method: "POST", path: "/api/admin/subcategories", permission: "catalogue:write", body: { categoryId: "c1", slug: "sub", name: "Sub" } },
  { handler: "subcategoryPatch", method: "PATCH", path: "/api/admin/subcategories/x1", permission: "catalogue:write", id: "x1", body: { name: "N" } },
  { handler: "subcategoryDelete", method: "DELETE", path: "/api/admin/subcategories/x1", permission: "catalogue:delete", id: "x1" },
  { handler: "pricing", method: "GET", path: "/api/admin/pricing", permission: "pricing:read" },
  { handler: "availability", method: "GET", path: "/api/admin/availability", permission: "catalogue:read" },
  { handler: "suppliers", method: "GET", path: "/api/admin/suppliers", permission: "supplier:read" },
  { handler: "supplierGet", method: "GET", path: "/api/admin/suppliers/x1", permission: "supplier:read", id: "x1" },
  { handler: "supplierPost", method: "POST", path: "/api/admin/suppliers", permission: "supplier:write", body: { slug: "sup", name: "Sup", type: "supplier" } },
  { handler: "supplierPatch", method: "PATCH", path: "/api/admin/suppliers/x1", permission: "supplier:write", id: "x1", body: { name: "N" } },
  { handler: "mappings", method: "GET", path: "/api/admin/supplier-mappings", permission: "supplier:read" },
  { handler: "mappingGet", method: "GET", path: "/api/admin/supplier-mappings/x1", permission: "supplier:read", id: "x1" },
  { handler: "mappingPost", method: "POST", path: "/api/admin/supplier-mappings", permission: "supplier:map", body: { supplierId: "s1", supplierSku: "A", variantId: null, mappingStatus: "unmapped" } },
  { handler: "mappingPatch", method: "PATCH", path: "/api/admin/supplier-mappings/x1", permission: "supplier:map", id: "x1", body: { mappingStatus: "rejected" } },
  { handler: "mappingCostPost", method: "POST", path: "/api/admin/supplier-mappings/x1/costs", permission: "pricing:write", id: "x1", body: { costCents: 100, currency: "EUR" } },
  { handler: "customers", method: "GET", path: "/api/admin/customers", permission: "customers:read" },
  { handler: "customerGet", method: "GET", path: "/api/admin/customers/x1", permission: "customers:read", id: "x1" },
  { handler: "customerPatch", method: "PATCH", path: "/api/admin/customers/x1", permission: "customers:manage", id: "x1", body: { status: "suspended" } },
  { handler: "orders", method: "GET", path: "/api/admin/orders", permission: "orders:read" },
  { handler: "orderGet", method: "GET", path: "/api/admin/orders/x1", permission: "orders:read", id: "x1" },
  { handler: "orderCancelPost", method: "POST", path: "/api/admin/orders/x1/cancel", permission: "orders:cancel", id: "x1", body: { confirm: true, reason: "Customer asked by phone" } },
  { handler: "exceptions", method: "GET", path: "/api/admin/exceptions", permission: "orders:read" },
  { handler: "exceptionResolvePost", method: "POST", path: "/api/admin/exceptions/x1/resolve", permission: "orders:manage", id: "x1", body: { confirm: true, reason: "Refund confirmed with the provider" } },
  { handler: "licenceBatchWithdrawPost", method: "POST", path: "/api/admin/licence-batches/x1/withdraw", permission: "licences:manage", id: "x1", body: { confirm: true, reason: "Supplier recalled the batch" } },
  { handler: "welcomeEmailPost", method: "POST", path: "/api/admin/orders/x1/welcome-email", permission: "orders:manage", id: "x1", body: { confirm: true, reason: "Order reviewed" } },
  { handler: "manualFulfilmentPost", method: "POST", path: "/api/admin/orders/x1/manual-fulfilment", permission: "orders:manage", id: "x1", body: { action: "fulfil", confirm: true, activationRequired: false, note: "Key emailed" } },
  { handler: "emailRetryPost", method: "POST", path: "/api/admin/email-outbox/x1/retry", permission: "orders:manage", id: "x1", body: { confirm: true, reason: "Mail provider fixed" } },
  { handler: "providerCases", method: "GET", path: "/api/admin/provider-cases", permission: "payments:read" },
  { handler: "providerCaseReleasePost", method: "POST", path: "/api/admin/provider-cases/x1/release", permission: "refunds:process", id: "x1", body: { confirm: true, reason: "Checked with the provider" } },
  { handler: "refundPost", method: "POST", path: "/api/admin/payments/x1/refunds", permission: "refunds:process", id: "x1", body: { amountCents: 100, reason: "Customer request", confirm: true } },
  { handler: "refundRetryPost", method: "POST", path: "/api/admin/refunds/x1/retry", permission: "refunds:process", id: "x1", body: { confirm: true, reason: "Retry after outage" } },
  { handler: "payments", method: "GET", path: "/api/admin/payments", permission: "payments:read" },
  { handler: "licences", method: "GET", path: "/api/admin/licences", permission: "licences:read" },
  { handler: "productImportPost", method: "POST", path: "/api/admin/product-imports", permission: "catalogue:write", body: { mode: "inspect", format: "csv", content: "name,slug\nA,a-a" } },
  { handler: "productImports", method: "GET", path: "/api/admin/product-imports", permission: "catalogue:read" },
  { handler: "productImportGet", method: "GET", path: "/api/admin/product-imports/x1", permission: "catalogue:read", id: "x1" },
  { handler: "productImportRollbackPost", method: "POST", path: "/api/admin/product-imports/x1/rollback", permission: "catalogue:delete", id: "x1", body: { confirm: true, reason: "Wrong file uploaded" } },
  { handler: "licenceBatches", method: "GET", path: "/api/admin/licence-batches", permission: "licences:read" },
  { handler: "licenceBatchGet", method: "GET", path: "/api/admin/licence-batches/x1", permission: "licences:read", id: "x1" },
  { handler: "licenceGet", method: "GET", path: "/api/admin/licences/x1", permission: "licences:read", id: "x1" },
  { handler: "licenceDisablePost", method: "POST", path: "/api/admin/licences/x1/disable", permission: "licences:manage", id: "x1", body: { confirm: true, reason: "Supplier recalled" } },
  { handler: "licenceExpiryPost", method: "POST", path: "/api/admin/licences/x1/expiry", permission: "licences:manage", id: "x1", body: { confirm: true, expiresAt: "2027-03-01T00:00:00Z", ref: "INV-1", reason: "Supplier confirmed by email" } },
  { handler: "licenceImport", method: "POST", path: "/api/admin/licences/import", permission: "licences:manage", body: { mode: "preview", format: "txt", content: "ABCDEF-123", product: "x" } },
  { handler: "assignments", method: "GET", path: "/api/admin/licence-assignments", permission: "licences:read" },
  { handler: "adminUsers", method: "GET", path: "/api/admin/admin-users", permission: "admins:read" },
  { handler: "adminUserPatch", method: "PATCH", path: "/api/admin/admin-users/x1", permission: "admins:manage", id: "x1", body: { role: "admin" } },
  { handler: "adminMfaResetPost", method: "POST", path: "/api/admin/admin-users/x1/reset-mfa", permission: "admins:manage", id: "x1", body: { confirm: true, reason: "Lost phone and codes" } },
  { handler: "invitations", method: "GET", path: "/api/admin/invitations", permission: "admins:read" },
  { handler: "adminInvitePost", method: "POST", path: "/api/admin/invitations", permission: "admins:manage", body: { email: "new@example.test", name: "New Person", role: "admin" } },
  { handler: "adminInviteDelete", method: "DELETE", path: "/api/admin/invitations/x1", permission: "admins:manage", id: "x1" },
  { handler: "configuration", method: "GET", path: "/api/admin/configuration", permission: "settings:read" },
  { handler: "audit", method: "GET", path: "/api/admin/audit", permission: "audit:read" },
  { handler: "coupons", method: "GET", path: "/api/admin/coupons", permission: "coupons:read" },
  { handler: "couponGet", method: "GET", path: "/api/admin/coupons/x1", permission: "coupons:read", id: "x1" },
  { handler: "couponPost", method: "POST", path: "/api/admin/coupons", permission: "coupons:manage", body: { code: "TEST10", kind: "percent", percentBps: 1000 } },
  { handler: "couponPatch", method: "PATCH", path: "/api/admin/coupons/x1", permission: "coupons:manage", id: "x1", body: { active: false } },
  { handler: "couponDelete", method: "DELETE", path: "/api/admin/coupons/x1", permission: "coupons:manage", id: "x1" },
  { handler: "settings", method: "GET", path: "/api/admin/settings", permission: "settings:read" },
  { handler: "settingsPatch", method: "PATCH", path: "/api/admin/settings", permission: "settings:manage", body: { lowStockThreshold: 3 } },
  { handler: "navigationGet", method: "GET", path: "/api/admin/navigation", permission: "settings:read" },
  { handler: "navigationPatch", method: "PATCH", path: "/api/admin/navigation", permission: "settings:manage", body: { menus: [{ slug: "tools", label: "Tools", categoryLinks: [], sections: [], viewAll: "/products" }] } },
  { handler: "navigationDelete", method: "DELETE", path: "/api/admin/navigation", permission: "settings:manage" },
  { handler: "productImagePost", method: "POST", path: "/api/admin/products/p1/images", permission: "catalogue:write", id: "p1", body: { contentBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" } },
  { handler: "productImagePatch", method: "PATCH", path: "/api/admin/products/p1/images", permission: "catalogue:write", id: "p1", body: { index: 0, alt: "x" } },
  { handler: "productImageDelete", method: "DELETE", path: "/api/admin/products/p1/images", permission: "catalogue:write", id: "p1", body: { index: 0 } },
  { handler: "orderInvoiceGet", method: "GET", path: "/api/admin/orders/x1/invoice", permission: "orders:read", id: "x1" },
  { handler: "salesReport", method: "GET", path: "/api/admin/reports/sales", permission: "reports:read" },
  { handler: "salesCsv", method: "GET", path: "/api/admin/reports/sales/csv", permission: "reports:read" },
  { handler: "supportTickets", method: "GET", path: "/api/admin/support", permission: "support:read" },
  { handler: "supportTicketGet", method: "GET", path: "/api/admin/support/x1", permission: "support:read", id: "x1" },
  { handler: "supportReplyPost", method: "POST", path: "/api/admin/support/x1/messages", permission: "support:manage", id: "x1", body: { body: "Hello" } },
  { handler: "supportTicketPatch", method: "PATCH", path: "/api/admin/support/x1", permission: "support:manage", id: "x1", body: { status: "closed" } },
  { handler: "supportRefundDecisionPost", method: "POST", path: "/api/admin/support/x1/refund-decision", permission: "support:manage", id: "x1", body: { decision: "decline", note: "Not eligible" } },
  { handler: "licenceReportDecisionPost", method: "POST", path: "/api/admin/support/x1/licence-decision", permission: "licences:manage", id: "x1", body: { confirm: true, decision: "decline", note: "The key works for us" } },
];

test("the endpoint table covers every handler of the admin API", () => {
  assert.deepEqual([...new Set(E.map((e) => e.handler))].sort(), Object.keys(api()).sort());
  assert.ok(E.every((e) => (PERMISSIONS as readonly string[]).includes(e.permission)));
});

test("anonymous callers get 401 from every admin endpoint, and nothing is read or written", async () => {
  const before = { audit: await t.db.adminAuditLog.count(), publishers: await t.db.publisher.count() };
  const anon = new Client();
  for (const e of E) {
    const res = await anon.send(anon.handlers[e.handler] as Handler, e.method, e.path, { body: e.body, params: e.id ? { id: e.id } : undefined });
    assert.equal(res.status, 401, `${e.method} ${e.path}`);
    assert.equal((await json(res)).error.code, "authentication_required");
  }
  assert.deepEqual({ audit: await t.db.adminAuditLog.count(), publishers: await t.db.publisher.count() }, before);
});

test("a signed-in CUSTOMER gets 403 from every admin endpoint", async () => {
  const shopper = await signedInCustomer();
  for (const e of E) {
    const res = await shopper.send(shopper.handlers[e.handler] as Handler, e.method, e.path, { body: e.body, params: e.id ? { id: e.id } : undefined });
    assert.equal(res.status, 403, `${e.method} ${e.path}`);
    assert.equal((await json(res)).error.code, "forbidden");
  }
});

test("a forged, malformed, expired or revoked admin session is rejected", async () => {
  const { c } = await staff();
  const cookie = [...c.jar.keys()][0];
  const forged = new Client();
  forged.jar.set(cookie, "A".repeat(43));
  assert.equal((await forged.send(forged.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 401);
  const garbage = new Client();
  garbage.jar.set(cookie, "not-a-token");
  assert.equal((await garbage.send(garbage.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 401);
  // signing out revokes the session on the server: replaying the old cookie no longer works
  const replay = new Client();
  replay.jar = new Map(c.jar);
  assert.equal((await c.send(c.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 200);
  assert.equal((await c.send(auth().adminLogout, "POST", "/api/admin/auth/logout", { body: {} })).status, 200);
  assert.equal((await replay.send(replay.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 401);
  // a disabled administrator's live session stops working at once
  const { c: other, id } = await signIn("other@example.test", "admin");
  assert.equal((await other.send(other.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 200);
  await t.db.adminUser.update({ where: { id }, data: { status: "disabled" } });
  assert.equal((await other.send(other.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 401);
});

test("every endpoint enforces exactly the permission it declares, for both roles", async () => {
  const s = await staff();
  const r = await root();
  for (const e of E) {
    const call = (c: Client) => c.send(c.handlers[e.handler] as Handler, e.method, e.path, { body: e.body, params: e.id ? { id: e.id } : undefined });
    const adminAllowed = ROLE_PERMISSIONS.admin.includes(e.permission);
    const asStaff = await call(s.c);
    if (adminAllowed) assert.notEqual(asStaff.status, 403, `admin should pass the gate on ${e.method} ${e.path}`);
    else {
      assert.equal(asStaff.status, 403, `admin must be refused ${e.method} ${e.path}`);
      assert.equal((await json(asStaff)).error.code, "forbidden");
    }
    const asRoot = await call(r.c);
    assert.notEqual(asRoot.status, 403, `super admin should pass the gate on ${e.method} ${e.path}`);
    assert.notEqual(asRoot.status, 401);
  }
});

test("mutations need a same-site Origin and a JSON body, before anything else happens", async () => {
  const { c } = await root();
  const body = { slug: "csrf", name: "CSRF" };
  for (const origin of [null, "https://evil.example", "https://shop.example.test.evil.example", "null"]) {
    const res = await c.send(c.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body, origin });
    assert.equal(res.status, 403, String(origin));
    assert.equal((await json(res)).error.code, "origin_not_allowed");
  }
  const text = await c.handlers.publisherPost(new Request(`${SITE}/api/admin/publishers`, { method: "POST", headers: { origin: SITE, "content-type": "text/plain", cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: JSON.stringify(body) }));
  assert.equal(text.status, 400);
  assert.equal(await t.db.publisher.count(), 0);
  assert.equal((await c.send(c.handlers.publisherPost as Handler, "GET", "/api/admin/publishers")).status, 405); // wrong method for the handler
});

// =============================== catalogue ===============================

test("publishers: create, edit, list, search and delete-only-when-empty, each audited", async () => {
  const { c, id: adminId } = await root();
  const created = await c.send(c.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body: { slug: "acme", name: "Acme Software", description: "Makes things" }, headers: { "x-request-id": "req-publisher-0001" } });
  assert.equal(created.status, 201);
  const pubId = (await json(created)).data.id as string;
  const dup = await c.send(c.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body: { slug: "acme", name: "Other" } });
  assert.equal(dup.status, 409);
  assert.equal((await json(dup)).error.code, "conflict");

  const patch = await c.send(c.handlers.publisherPatch as Handler, "PATCH", `/api/admin/publishers/${pubId}`, { params: { id: pubId }, body: { name: "Acme Software Ltd" } });
  assert.equal(patch.status, 200);
  const noop = await c.send(c.handlers.publisherPatch as Handler, "PATCH", `/api/admin/publishers/${pubId}`, { params: { id: pubId }, body: { name: "Acme Software Ltd" } });
  assert.equal((await json(noop)).data.changed, false);

  const list = await json(await c.send(c.handlers.publishers as Handler, "GET", "/api/admin/publishers?q=acme"));
  assert.equal(list.data.length, 1);
  assert.deepEqual([list.meta.total, list.meta.page, list.meta.pageSize], [1, 1, 25]);
  assert.equal(list.data[0].productCount, 0);
  assert.equal((await json(await c.send(c.handlers.publishers as Handler, "GET", "/api/admin/publishers?q=zzz"))).data.length, 0);

  const rows = (await audit()).filter((r) => r.action !== "admin.login"); // signing in is audited too; this test is about the publisher changes
  assert.deepEqual(rows.map((r) => r.action), ["publisher.create", "publisher.update"]); // the no-op wrote nothing
  assert.equal(rows[0].adminId, adminId);
  assert.equal(rows[0].adminEmail, "root@example.test");
  assert.equal(rows[0].entityType, "Publisher");
  assert.equal(rows[0].entityId, pubId);
  assert.equal(rows[0].correlationId, "req-publisher-0001");
  assert.deepEqual((rows[1].metadata as { changes: unknown }).changes, { name: { from: "Acme Software", to: "Acme Software Ltd" } });

  // a family makes it "in use": deletion is refused with the reason, then allowed once it is empty
  const v = await createVariant(t.db, { key: "p" });
  const fam = await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id }, select: { familyId: true } });
  await t.db.productFamily.update({ where: { id: fam.familyId }, data: { publisherId: pubId } });
  const refused = await c.send(c.handlers.publisherDelete as Handler, "DELETE", `/api/admin/publishers/${pubId}`, { params: { id: pubId } });
  assert.equal(refused.status, 409);
  assert.equal((await json(refused)).error.code, "in_use");
  assert.equal(await t.db.publisher.count({ where: { id: pubId } }), 1);
  await t.db.productFamily.update({ where: { id: fam.familyId }, data: { publisherId: (await t.db.publisher.findUniqueOrThrow({ where: { slug: "test-publisher" } })).id } });
  assert.equal((await c.send(c.handlers.publisherDelete as Handler, "DELETE", `/api/admin/publishers/${pubId}`, { params: { id: pubId } })).status, 200);
  assert.deepEqual((await audit()).map((r) => r.action).filter((a) => a !== "admin.login"), ["publisher.create", "publisher.update", "publisher.delete"]);
});

test("categories and subcategories: hierarchy is enforced and nothing is orphaned", async () => {
  const { c } = await root();
  const post = (h: "categoryPost" | "subcategoryPost", path: string, body: unknown) => c.send(c.handlers[h] as Handler, "POST", path, { body });
  const cat = (await json(await post("categoryPost", "/api/admin/categories", { slug: "tools", name: "Tools" }))).data.id as string;
  const other = (await json(await post("categoryPost", "/api/admin/categories", { slug: "games", name: "Games" }))).data.id as string;
  const sub = (await json(await post("subcategoryPost", "/api/admin/subcategories", { categoryId: cat, slug: "editors", name: "Editors" }))).data.id as string;
  assert.equal((await post("subcategoryPost", "/api/admin/subcategories", { categoryId: cat, slug: "editors", name: "Again" })).status, 409);
  assert.equal((await post("subcategoryPost", "/api/admin/subcategories", { categoryId: "no-such-category", slug: "xx", name: "X" })).status, 404);

  // a family in Tools › Editors cannot be moved into Games while keeping that subcategory
  const v = await createVariant(t.db, { key: "h" });
  const familyId = (await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id }, select: { familyId: true } })).familyId;
  const patch = (body: unknown) => c.send(c.handlers.familyPatch as Handler, "PATCH", `/api/admin/families/${familyId}`, { params: { id: familyId }, body });
  assert.equal((await patch({ categoryId: cat, subcategoryId: sub })).status, 200);
  const wrong = await patch({ categoryId: other });
  assert.equal(wrong.status, 422);
  assert.equal((await json(wrong)).error.code, "invalid_hierarchy");
  const mismatch = await patch({ categoryId: other, subcategoryId: sub });
  assert.equal(mismatch.status, 422);
  assert.equal((await patch({ categoryId: other, subcategoryId: null })).status, 200);
  assert.equal((await t.db.productFamily.findUniqueOrThrow({ where: { id: familyId } })).subcategoryId, null);

  // deletion is refused while anything uses a category or subcategory
  await patch({ categoryId: cat, subcategoryId: sub });
  const del = (h: "categoryDelete" | "subcategoryDelete", path: string, id: string) => c.send(c.handlers[h] as Handler, "DELETE", `${path}/${id}`, { params: { id } });
  assert.equal((await del("subcategoryDelete", "/api/admin/subcategories", sub)).status, 409);
  assert.equal((await del("categoryDelete", "/api/admin/categories", cat)).status, 409);
  await patch({ categoryId: other, subcategoryId: null });
  assert.equal((await del("subcategoryDelete", "/api/admin/subcategories", sub)).status, 200);
  assert.equal((await del("categoryDelete", "/api/admin/categories", cat)).status, 200);
  assert.equal(await t.db.productFamily.count({ where: { id: familyId } }), 1); // the family is still there
});

test("product edits: unknown stays null, server-owned fields are refused, changes are audited as a diff", async () => {
  const { c } = await staff();
  const v = await createVariant(t.db, { key: "e", name: "Editable", status: "draft", origin: "commercial" });
  const patch = (body: unknown) => c.send(c.handlers.productPatch as Handler, "PATCH", `/api/admin/products/${v.id}`, { params: { id: v.id }, body });

  const res = await patch({ name: "Editable Pro", sku: "SKU-1", licenceType: null, region: null, termMonths: null, features: ["a", "b"] });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const row = await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } });
  assert.deepEqual([row.name, row.sku, row.licenceType, row.region, row.termMonths, row.features], ["Editable Pro", "SKU-1", null, null, null, ["a", "b"]]);
  const entry = (await audit("product.update"))[0];
  assert.equal(entry.entityId, v.id);
  assert.deepEqual(Object.keys((entry.metadata as { changes: object }).changes).sort(), ["features", "licenceType", "name", "region", "sku"]);

  // fields the server owns cannot be sent, by any route
  for (const body of [{ origin: "commercial" }, { sellingPriceCents: 1 }, { price: 1 }, { id: "other" }, { slug: "x" }, { stockQuantity: 5 }, { availability: "in_stock" }, { sourceName: "x" }]) {
    const bad = await patch(body);
    assert.equal(bad.status, 400, JSON.stringify(body));
  }
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).origin, "commercial");

  // a duplicate SKU is a conflict and leaves neither a change nor an audit row
  const other = await createVariant(t.db, { key: "e2", sku: "TAKEN-1" });
  const dup = await c.send(c.handlers.productPatch as Handler, "PATCH", `/api/admin/products/${other.id}`, { params: { id: other.id }, body: { sku: "SKU-1" } });
  assert.equal(dup.status, 409);
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: other.id } })).sku, "TAKEN-1");
  assert.equal((await audit("product.update")).length, 1);

  // an unknown id is a 404, a malformed one too
  assert.equal((await c.send(c.handlers.productPatch as Handler, "PATCH", "/api/admin/products/nope", { params: { id: "nope" }, body: { name: "X" } })).status, 404);
  assert.equal((await c.send(c.handlers.productPatch as Handler, "PATCH", "/api/admin/products/%00", { params: { id: "../../x" }, body: { name: "X" } })).status, 404);
});

test("a reference product cannot be activated, approved, priced for sale, marked in stock or mapped, by any route", async () => {
  const { c } = await root();
  const v = await ref("r");
  const post = (h: "productPatch" | "productPricePost" | "productAvailabilityPost", suffix: string, body: unknown, method = "POST") => c.send(c.handlers[h] as Handler, method, `/api/admin/products/${v.id}${suffix}`, { params: { id: v.id }, body });
  for (const status of ["active", "pending_review"]) assert.equal((await post("productPatch", "", { status }, "PATCH")).status, 422, status);
  assert.equal((await post("productPricePost", "/price", { currency: "EUR", sellingPriceCents: 4990, taxInclusive: false })).status, 422);
  assert.equal((await post("productPricePost", "/price", { currency: "EUR", listPriceCents: 9990, sellingPriceCents: 4990, taxInclusive: false })).status, 422);
  for (const a of ["in_stock", "low_stock"]) assert.equal((await post("productAvailabilityPost", "/availability", { availability: a })).status, 422, a);
  // a supplier SKU cannot be mapped to it either
  const sup = await json(await c.send(c.handlers.supplierPost as Handler, "POST", "/api/admin/suppliers", { body: { slug: "sup-r", name: "Sup", type: "distributor" } }));
  const mapped = await c.send(c.handlers.mappingPost as Handler, "POST", "/api/admin/supplier-mappings", { body: { supplierId: sup.data.id, supplierSku: "R-1", variantId: v.id, mappingStatus: "mapped" } });
  assert.equal(mapped.status, 422);
  assert.equal((await json(mapped)).error.code, "reference_only");
  // what is allowed: the publisher's reference price, and restrictive availability
  assert.equal((await post("productPricePost", "/price", { currency: "EUR", referencePriceCents: 5900, taxInclusive: false })).status, 200);
  assert.equal((await post("productAvailabilityPost", "/availability", { availability: "unavailable" })).status, 200);
  const row = await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id }, include: { prices: true } });
  assert.deepEqual([row.status, row.origin, row.prices[0].sellingPriceCents, row.prices[0].priceBasis, row.prices[0].referencePriceCents], ["inactive", "reference", null, null, 5900]);
  assert.equal(await t.db.supplierProduct.count(), 0);
});

test("activating a commercial product is an approval: super admin only", async () => {
  const s = await staff();
  const r = await root();
  const v = await createVariant(t.db, { key: "act", status: "draft", origin: "commercial" });
  const patch = (c: Client, body: unknown) => c.send(c.handlers.productPatch as Handler, "PATCH", `/api/admin/products/${v.id}`, { params: { id: v.id }, body });
  const denied = await patch(s.c, { status: "active" });
  assert.equal(denied.status, 403);
  assert.equal((await json(denied)).error.code, "forbidden");
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).status, "draft");
  assert.equal((await patch(s.c, { status: "inactive", name: "Renamed" })).status, 200); // an administrator may still edit and deactivate
  assert.equal((await patch(r.c, { status: "active" })).status, 200);
  const statuses = await audit("product.status");
  assert.deepEqual(statuses.map((x) => (x.metadata as { to: string }).to), ["inactive", "active"]);
});

test("prices: cents only, the basis is set by the server, changes are audited with before and after, an empty price clears the row", async () => {
  const { c } = await root();
  const v = await createVariant(t.db, { key: "pr", origin: "commercial", priceCents: null, supplier: "none" });
  const price = (body: unknown) => c.send(c.handlers.productPricePost as Handler, "POST", `/api/admin/products/${v.id}/price`, { params: { id: v.id }, body, headers: { "x-request-id": "req-price-00001" } });
  for (const bad of [
    { currency: "EUR", sellingPriceCents: 49.9, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: "4990", taxInclusive: false },
    { currency: "EUR", sellingPriceCents: -5, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: 4990, taxInclusive: false, priceBasis: "publisher_reference" },
    { currency: "EUR", sellingPriceCents: 4990, taxInclusive: false, totalCents: 1 },
    { currency: "EUR", sellingPriceCents: 4990, taxInclusive: false, tax: 21 },
  ]) assert.equal((await price(bad)).status, 400, JSON.stringify(bad));
  assert.equal(await t.db.variantPrice.count(), 0);

  assert.equal((await price({ currency: "EUR", referencePriceCents: 5900, sellingPriceCents: 4990, taxInclusive: false })).status, 200);
  let row = await t.db.variantPrice.findFirstOrThrow({ where: { variantId: v.id } });
  assert.deepEqual([row.sellingPriceCents, row.referencePriceCents, row.priceBasis, row.taxInclusive], [4990, 5900, "licensehub", false]);
  assert.equal((await price({ currency: "EUR", referencePriceCents: 5900, sellingPriceCents: 4490, taxInclusive: false })).status, 200);
  assert.equal((await price({ currency: "EUR", referencePriceCents: 5900, sellingPriceCents: 4490, taxInclusive: false })).status, 200); // unchanged: no audit row
  assert.equal((await price({ currency: "GBP", sellingPriceCents: 3990, taxInclusive: true })).status, 200);
  assert.equal(await t.db.variantPrice.count(), 2);
  const rows = await audit("price.set");
  assert.equal(rows.length, 3);
  assert.deepEqual((rows[1].metadata as { changes: unknown }).changes, { sellingPriceCents: { from: 4990, to: 4490 } });
  assert.equal(rows[1].correlationId, "req-price-00001");

  assert.equal((await price({ currency: "GBP", taxInclusive: false })).status, 200); // all empty -> the GBP row is removed
  assert.equal(await t.db.variantPrice.count({ where: { currency: "GBP" } }), 0);
  assert.equal((await audit("price.clear")).length, 1);
  row = await t.db.variantPrice.findFirstOrThrow({ where: { variantId: v.id } });
  assert.equal(row.sellingPriceCents, 4490);
});

test("availability: restricting is always allowed; 'in stock' only with an authorised supplier covering a commercial product", async () => {
  const { c } = await root();
  const authorised = await createVariant(t.db, { key: "av1", origin: "commercial", availability: "unknown", supplier: "authorised" });
  const unconfirmed = await createVariant(t.db, { key: "av2", origin: "commercial", availability: "unknown", supplier: "unconfirmed" });
  const none = await createVariant(t.db, { key: "av3", origin: "commercial", availability: "unknown", supplier: "none" });
  const set = (id: string, availability: string) => c.send(c.handlers.productAvailabilityPost as Handler, "POST", `/api/admin/products/${id}/availability`, { params: { id }, body: { availability } });
  assert.equal((await set(authorised.id, "in_stock")).status, 200);
  assert.equal((await set(unconfirmed.id, "in_stock")).status, 422);
  assert.equal((await set(none.id, "low_stock")).status, 422);
  assert.equal((await set(none.id, "unavailable")).status, 200);
  assert.equal((await set(authorised.id, "out_of_stock")).status, 200);
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: unconfirmed.id } })).availability, "unknown");
  assert.deepEqual((await audit("product.availability")).map((r) => (r.metadata as { to: string }).to), ["in_stock", "unavailable", "out_of_stock"]);
});

// =============================== supply ===============================

test("suppliers start inactive with no agreement; confirming an agreement needs an attestation and is audited", async () => {
  const { c } = await root();
  const created = await c.send(c.handlers.supplierPost as Handler, "POST", "/api/admin/suppliers", { body: { slug: "dist-one", name: "Distributor One", type: "distributor" } });
  assert.equal(created.status, 201);
  const id = (await json(created)).data.id as string;
  const row = await t.db.supplier.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([row.active, row.agreementConfirmed], [false, false]);
  const patch = (body: unknown) => c.send(c.handlers.supplierPatch as Handler, "PATCH", `/api/admin/suppliers/${id}`, { params: { id }, body });
  assert.equal((await patch({ agreementConfirmed: true })).status, 400);
  assert.equal((await patch({ credentials: "secret" })).status, 400);
  assert.equal((await patch({ apiKey: "sk_live_x" })).status, 400);
  assert.equal((await t.db.supplier.findUniqueOrThrow({ where: { id } })).agreementConfirmed, false);
  assert.equal((await patch({ agreementConfirmed: true, attestation: true, active: true })).status, 200);
  const agreement = (await audit("supplier.agreement"))[0];
  assert.deepEqual([agreement.adminEmail, (agreement.metadata as { from: boolean; to: boolean; attestedBy: string }).to, (agreement.metadata as { attestedBy: string }).attestedBy], ["root@example.test", true, "root@example.test"]);
  const detail = await json(await c.send(c.handlers.supplierGet as Handler, "GET", `/api/admin/suppliers/${id}`, { params: { id } }));
  assert.equal(JSON.stringify(detail).toLowerCase().includes("credential"), false); // no credential field exists in any supplier response
  assert.equal((await c.send(c.handlers.supplierGet as Handler, "GET", "/api/admin/suppliers/missing", { params: { id: "missing" } })).status, 404);
});

test("mapping: resale is authorised only through the domain rule; the API cannot grant it", async () => {
  const { c } = await root();
  const v = await createVariant(t.db, { key: "map", origin: "commercial", priceCents: null, supplier: "none" });
  const sup = (await json(await c.send(c.handlers.supplierPost as Handler, "POST", "/api/admin/suppliers", { body: { slug: "map-sup", name: "Map Sup", type: "supplier" } }))).data.id as string;
  const map = (body: unknown) => c.send(c.handlers.mappingPost as Handler, "POST", "/api/admin/supplier-mappings", { body });
  assert.equal((await map({ supplierId: sup, supplierSku: "A-1", variantId: null, mappingStatus: "mapped" })).status, 422); // mapped needs a product
  assert.equal((await map({ supplierId: sup, supplierSku: "A-1", variantId: v.id, mappingStatus: "unmapped" })).status, 422); // unmapped must not point at one
  assert.equal((await map({ supplierId: sup, supplierSku: "A-1", variantId: v.id, mappingStatus: "mapped", resaleAuthorised: true })).status, 400); // no such field
  assert.equal((await map({ supplierId: sup, supplierSku: "A-1", variantId: "missing", mappingStatus: "mapped" })).status, 404);
  const ok = await map({ supplierId: sup, supplierSku: "A-1", supplierName: "Product A", variantId: v.id, mappingStatus: "mapped" });
  assert.equal(ok.status, 201);
  const mappingId = (await json(ok)).data.id as string;

  const authorisedOf = async () => (await json(await c.send(c.handlers.productGet as Handler, "GET", `/api/admin/products/${v.id}`, { params: { id: v.id } }))).data.product.resaleAuthorised as boolean;
  assert.equal(await authorisedOf(), false); // mapped, but the supplier is inactive with no agreement
  await c.send(c.handlers.supplierPatch as Handler, "PATCH", `/api/admin/suppliers/${sup}`, { params: { id: sup }, body: { active: true } });
  assert.equal(await authorisedOf(), false); // active, still no agreement
  await c.send(c.handlers.supplierPatch as Handler, "PATCH", `/api/admin/suppliers/${sup}`, { params: { id: sup }, body: { agreementConfirmed: true, attestation: true } });
  assert.equal(await authorisedOf(), true); // active + agreement + mapped + commercial
  const unmap = await c.send(c.handlers.mappingPatch as Handler, "PATCH", `/api/admin/supplier-mappings/${mappingId}`, { params: { id: mappingId }, body: { mappingStatus: "rejected" } });
  assert.equal(unmap.status, 200);
  assert.equal((await t.db.supplierProduct.findUniqueOrThrow({ where: { id: mappingId } })).variantId, null);
  assert.equal(await authorisedOf(), false);
  assert.deepEqual((await audit()).filter((r) => r.entityType === "SupplierProduct").map((r) => r.action), ["mapping.create", "mapping.update"]);
});

test("supplier cost is its own history, never a selling price, and needs the pricing permission", async () => {
  const r = await root();
  const s = await staff();
  const v = await createVariant(t.db, { key: "cost", origin: "commercial", priceCents: 10_000, supplier: "authorised" });
  const sp = await t.db.supplierProduct.findFirstOrThrow({ where: { variantId: v.id } });
  const post = (c: Client, body: unknown) => c.send(c.handlers.mappingCostPost as Handler, "POST", `/api/admin/supplier-mappings/${sp.id}/costs`, { params: { id: sp.id }, body });
  assert.equal((await post(s.c, { costCents: 3150, currency: "EUR" })).status, 403);
  assert.equal((await post(r.c, { costCents: 31.5, currency: "EUR" })).status, 400);
  assert.equal((await post(r.c, { costCents: 3150, currency: "EUR", sellingPriceCents: 1 })).status, 400);
  assert.equal((await post(r.c, { costCents: 3150, currency: "EUR" })).status, 201);
  assert.equal((await post(r.c, { costCents: 2900, currency: "EUR" })).status, 201);
  assert.equal(await t.db.supplierCost.count({ where: { supplierProductId: sp.id } }), 2); // appended, not overwritten
  assert.equal((await t.db.variantPrice.findFirstOrThrow({ where: { variantId: v.id } })).sellingPriceCents, 10_000); // the selling price is untouched
  const pricing = await json(await r.c.send(r.c.handlers.pricing as Handler, "GET", "/api/admin/pricing"));
  const line = pricing.data.find((x: { id: string }) => x.id === v.id);
  assert.equal(line.supplierCost.costCents, 2900);
  assert.equal(line.price.sellingPriceCents, 10_000);
  assert.equal(line.margin.marginCents, 7100);
});

// =============================== customers, orders, payments, licences ===============================

test("customers: lists and details never contain credentials; suspending ends sessions and is audited; deleted is final", async () => {
  const { c } = await staff();
  const shopper = await signedInCustomer();
  const cust = await t.db.customer.findFirstOrThrow({ where: { email: "shopper@example.test" } });
  await t.db.address.create({ data: { customerId: cust.id, kind: "billing", name: "Shopper", line1: "1 Test Street", city: "Testville", countryCode: "XX" } });

  const list = await c.send(c.handlers.customers as Handler, "GET", "/api/admin/customers");
  assert.equal(list.status, 200);
  const listed = await json(list);
  assert.equal(listed.data[0].email, "shopper@example.test");
  const detail = await json(await c.send(c.handlers.customerGet as Handler, "GET", `/api/admin/customers/${cust.id}`, { params: { id: cust.id } }));
  assert.equal(detail.data.customer.addresses.length, 1);
  assert.equal(detail.data.customer.activeSessions, 2); // the registration session and the sign-in
  for (const body of [listed, detail]) {
    const text = JSON.stringify(body);
    for (const secret of ["passwordHash", "scrypt$", "tokenHash", "verificationToken", "resetToken", "a customer passphrase here"]) assert.equal(text.includes(secret), false, secret);
  }

  const suspend = await c.send(c.handlers.customerPatch as Handler, "PATCH", `/api/admin/customers/${cust.id}`, { params: { id: cust.id }, body: { status: "suspended" } });
  assert.equal(suspend.status, 200);
  assert.equal((await shopper.send(auth().session, "GET", "/api/auth/session").then(json)).customer, null); // their browser is signed out
  assert.equal((await audit("customer.status"))[0].entityId, cust.id);
  assert.equal((await c.send(c.handlers.customerPatch as Handler, "PATCH", `/api/admin/customers/${cust.id}`, { params: { id: cust.id }, body: { status: "suspended" } })).status, 409);
  assert.equal((await c.send(c.handlers.customerPatch as Handler, "PATCH", `/api/admin/customers/${cust.id}`, { params: { id: cust.id }, body: { status: "deleted" } })).status, 400);
  assert.equal((await c.send(c.handlers.customerPatch as Handler, "PATCH", `/api/admin/customers/${cust.id}`, { params: { id: cust.id }, body: { status: "active", email: "x@y.zz", passwordHash: "x" } })).status, 400);
  await t.db.customer.update({ where: { id: cust.id }, data: { status: "deleted" } });
  assert.equal((await c.send(c.handlers.customerPatch as Handler, "PATCH", `/api/admin/customers/${cust.id}`, { params: { id: cust.id }, body: { status: "active" } })).status, 422);
});

async function makeOrder() {
  const v = await createVariant(t.db, { key: "order", name: "Original Name", origin: "commercial", priceCents: 12_345 });
  const customer = await t.db.customer.create({ data: { email: "buyer@example.test", name: "Buyer" } });
  const order = await t.db.order.create({
    data: {
      orderNumber: "LH-TEST-0001", customerId: customer.id, status: "paid", paymentStatus: "paid", fulfilmentStatus: "unfulfilled", currency: "EUR",
      subtotalCents: 12_345, taxCents: 0, totalCents: 12_345, taxBasis: "none", billingAddress: { name: "Buyer", line1: "9 Test Road", city: "Testville", countryCode: "XX" }, placedAt: NOW,
      items: { create: { variantId: v.id, productName: "Original Name", variantLabel: "1 device", publisherName: "Test Publisher", sku: null, productSnapshot: { licenceType: "perpetual" }, quantity: 1, unitPriceCents: 12_345, taxRateBps: 0, taxCents: 0, totalCents: 12_345 } },
      events: { create: { toStatus: "paid", actor: "system" } },
      payments: { create: { provider: "test", providerPaymentId: "pay_1", idempotencyKey: "ik-1", amountCents: 12_345, currency: "EUR", status: "paid" } },
    },
    select: { id: true },
  });
  return { v, order, customer };
}

test("orders and payments: real rows only, read-only, historical data does not follow the catalogue, and nothing can change them", async () => {
  const { c } = await staff();
  assert.deepEqual((await json(await c.send(c.handlers.orders as Handler, "GET", "/api/admin/orders"))).data, []); // no fake rows
  assert.deepEqual((await json(await c.send(c.handlers.payments as Handler, "GET", "/api/admin/payments"))).data, []);
  const { v, order } = await makeOrder();

  const list = await json(await c.send(c.handlers.orders as Handler, "GET", "/api/admin/orders?q=LH-TEST"));
  assert.deepEqual([list.data.length, list.data[0].orderNumber, list.data[0].totalCents, list.data[0].customer.email], [1, "LH-TEST-0001", 12_345, "buyer@example.test"]);
  // the catalogue changes afterwards: the order still shows what was sold
  await t.db.productVariant.update({ where: { id: v.id }, data: { name: "Renamed Later" } });
  await t.db.variantPrice.updateMany({ where: { variantId: v.id }, data: { sellingPriceCents: 99 } });
  const detail = await json(await c.send(c.handlers.orderGet as Handler, "GET", `/api/admin/orders/${order.id}`, { params: { id: order.id } }));
  assert.deepEqual([detail.data.items[0].productName, detail.data.items[0].unitPriceCents, detail.data.totalCents, detail.data.billingAddress.line1], ["Original Name", 12_345, 12_345, "9 Test Road"]);
  assert.equal(detail.data.payments[0].status, "paid");
  const pays = await json(await c.send(c.handlers.payments as Handler, "GET", "/api/admin/payments"));
  assert.equal(pays.data[0].status, "paid");
  for (const body of [list, detail, pays]) assert.equal(/idempotency|secret|webhookSecret/i.test(JSON.stringify(body)), false);

  // there is no way to write to orders, payments, licences or webhooks through /api/admin
  for (const [h, method, path] of [["orders", "POST", "/api/admin/orders"], ["orderGet", "PATCH", `/api/admin/orders/${order.id}`], ["orderGet", "DELETE", `/api/admin/orders/${order.id}`], ["payments", "POST", "/api/admin/payments"], ["payments", "PATCH", "/api/admin/payments"], ["licences", "POST", "/api/admin/licences"], ["assignments", "POST", "/api/admin/licence-assignments"]] as const) {
    assert.equal((await c.send(c.handlers[h] as Handler, method, path, { body: { status: "paid", totalCents: 1 }, params: { id: order.id } })).status, 405, `${method} ${path}`);
  }
  const root_ = await root();
  const fallback = auth().adminFallback;
  for (const [i, method] of (["GET", "POST", "PATCH", "DELETE"] as const).entries()) {
    assert.equal((await root_.c.send(fallback[i], method, `/api/admin/orders/${order.id}/mark-paid`, { body: {}, params: { path: `orders/${order.id}/mark-paid` } })).status, 404);
    assert.equal((await root_.c.send(fallback[i], method, "/api/admin/licences/keys", { body: {}, params: { path: "licences/keys" } })).status, 404);
  }
  const after = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([after.status, after.paymentStatus, after.totalCents], ["paid", "paid", 12_345]);
});

test("licence inventory: counts and statuses are visible, the key is never selectable or returned", async () => {
  const { c } = await staff();
  const empty = await json(await c.send(c.handlers.licences as Handler, "GET", "/api/admin/licences"));
  assert.deepEqual(empty.data, []);
  const v = await createVariant(t.db, { key: "lic", origin: "commercial" });
  const PLAINTEXT = "TEST-PLAINTEXT-KEY-SHOULD-NEVER-APPEAR";
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: PLAINTEXT }, TEST_KEY);
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: `${PLAINTEXT}-2` }, TEST_KEY);
  await t.sql(`UPDATE "LicenceInventory" SET status = 'invalid' WHERE id = (SELECT id FROM "LicenceInventory" ORDER BY id LIMIT 1)`);
  const stored = await t.db.licenceInventory.findFirstOrThrow({ select: { keyCiphertext: true, keyFingerprint: true } });
  const responses = await Promise.all([
    c.send(c.handlers.licences as Handler, "GET", "/api/admin/licences").then(json),
    c.send(c.handlers.assignments as Handler, "GET", "/api/admin/licence-assignments").then(json),
    c.send(c.handlers.dashboard as Handler, "GET", "/api/admin/dashboard").then(json),
    c.send(c.handlers.productGet as Handler, "GET", `/api/admin/products/${v.id}`, { params: { id: v.id } }).then(json),
    c.send(c.handlers.products as Handler, "GET", "/api/admin/products").then(json),
  ]);
  const text = JSON.stringify(responses);
  for (const secret of [PLAINTEXT, stored.keyCiphertext, stored.keyFingerprint, "keyCiphertext", "keyFingerprint"]) assert.equal(text.includes(secret), false, secret.slice(0, 20));
  assert.equal(responses[0].data.length, 2);
  assert.ok(responses[0].data.every((r: { keyShown: boolean }) => r.keyShown === false));
  assert.equal(responses[2].data.counts.licences.total, 2);
  assert.deepEqual(responses[3].data.product.licenceStock, { available: 1, invalid: 1 });
});

// =============================== administrators ===============================

test("administrators cannot elevate themselves or anyone without the permission", async () => {
  const s = await staff();
  const r = await root();
  const patch = (c: Client, id: string, body: unknown) => c.send(c.handlers.adminUserPatch as Handler, "PATCH", `/api/admin/admin-users/${id}`, { params: { id }, body });
  // an ordinary administrator cannot change roles at all, including their own
  assert.equal((await patch(s.c, s.id, { role: "super_admin" })).status, 403);
  assert.equal((await patch(s.c, r.id, { role: "admin" })).status, 403);
  assert.equal((await patch(s.c, s.id, { status: "active" })).status, 403);
  assert.equal((await t.db.adminUser.findUniqueOrThrow({ where: { id: s.id } })).role, "admin");
  // nobody changes themselves, not even a super admin
  const self = await patch(r.c, r.id, { role: "admin" });
  assert.equal(self.status, 422);
  assert.equal((await json(self)).error.code, "self_change");
  assert.equal((await patch(r.c, r.id, { status: "disabled" })).status, 422);
  // fields beyond role and status are refused by name
  for (const body of [{ permissions: ["admins:manage"] }, { email: "x@y.zz" }, { passwordHash: "x" }, { isSuperAdmin: true }]) assert.equal((await patch(r.c, s.id, body)).status, 400, JSON.stringify(body));
  // an id that is not an administrator is a 404, never a different person's record
  assert.equal((await patch(r.c, "no-such-admin", { role: "admin" })).status, 404);
  assert.equal((await t.db.adminUser.findUniqueOrThrow({ where: { id: r.id } })).role, "super_admin");
  // a super admin promotes another administrator: that person's sessions end, the change is audited with both roles
  assert.equal((await patch(r.c, s.id, { role: "super_admin" })).status, 200);
  assert.equal((await s.c.send(s.c.handlers.dashboard as Handler, "GET", "/api/admin/dashboard")).status, 401);
  const entry = (await audit("admin.role"))[0];
  assert.deepEqual([entry.entityId, (entry.metadata as { from: string }).from, (entry.metadata as { to: string }).to], [s.id, "admin", "super_admin"]);
});

test("two super administrators demoting each other at the same moment cannot leave the system without one", async () => {
  const a = await root();
  const b = await signIn("second-root@example.test", "super_admin");
  const patch = (c: Client, id: string, body: unknown) => c.send(c.handlers.adminUserPatch as Handler, "PATCH", `/api/admin/admin-users/${id}`, { params: { id }, body });
  const [x, y] = await Promise.all([patch(a.c, b.id, { role: "admin" }), patch(b.c, a.id, { role: "admin" })]);
  assert.deepEqual([x.status, y.status].sort(), [200, 403]); // exactly one wins; the other has lost the authority to act
  assert.equal(await t.db.adminUser.count({ where: { role: "super_admin", status: "active" } }), 1);
  const [p, q] = await Promise.all([patch(a.c, b.id, { status: "disabled" }), patch(b.c, a.id, { status: "disabled" })]);
  assert.ok([p.status, q.status].every((code) => code !== 500));
  assert.ok((await t.db.adminUser.count({ where: { role: "super_admin", status: "active" } })) >= 1);
});

test("the admin user list shows no credentials and reports last activity", async () => {
  const r = await root();
  await staff();
  const list = await json(await r.c.send(r.c.handlers.adminUsers as Handler, "GET", "/api/admin/admin-users"));
  assert.equal(list.data.length, 2);
  assert.ok(list.data.every((a: { lastActiveAt: string | null }) => a.lastActiveAt !== null));
  const text = JSON.stringify(list);
  for (const secret of ["passwordHash", "scrypt$", "tokenHash", "sessionId", PASSWORD]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(Object.keys(list.data[0]).sort(), ["createdAt", "email", "id", "lastActiveAt", "mfaEnabled", "name", "role", "status"]);
});

// =============================== configuration, audit, secrets ===============================

test("configuration reports states only and cannot change anything; commerce is read-only", async () => {
  const secretEnv: Env = { ...OFF_ENV, PAYMENT_SECRET_KEY: "sk_live_SUPERSECRET_VALUE", PAYMENT_WEBHOOK_SECRET: "whsec_SUPERSECRET_VALUE", DATABASE_URL: "postgresql://admin:pa55word@db.internal/prod" };
  const r = await signIn("cfg-root@example.test", "super_admin", api(secretEnv));
  const res = await r.c.send(r.c.handlers.configuration as Handler, "GET", "/api/admin/configuration");
  const body = await json(res);
  const text = JSON.stringify(body);
  for (const secret of ["sk_live_SUPERSECRET_VALUE", "whsec_SUPERSECRET_VALUE", "pa55word", "db.internal", Buffer.alloc(32, 7).toString("base64")]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual([body.data.commerce.enabled, body.data.commerce.control, body.data.payment.providerImplementation, body.data.payment.credentials, body.data.database.reachable], [false, "environment", "fake", "configured", true]);
  for (const method of ["POST", "PATCH", "DELETE"] as const) assert.equal((await r.c.send(r.c.handlers.configuration as Handler, method, "/api/admin/configuration", { body: { commerceEnabled: true } })).status, 405);
  const dash = await json(await r.c.send(r.c.handlers.dashboard as Handler, "GET", "/api/admin/dashboard"));
  assert.equal(dash.data.config.commerce.enabled, false);
  assert.equal(JSON.stringify(dash).includes("SUPERSECRET"), false);
});

test("configuration lists what is missing before ordering opens: seller details come from the database, legal text from the placeholder state, and no secret or invented value appears", async () => {
  const secretEnv: Env = { ...OFF_ENV, PAYMENT_SECRET_KEY: "sk_live_SUPERSECRET_VALUE", PAYMENT_WEBHOOK_SECRET: "whsec_SUPERSECRET_VALUE", DATABASE_URL: "postgresql://admin:pa55word@db.internal/prod" };
  const r = await signIn("ready-root@example.test", "super_admin", api(secretEnv));
  const read = async () => (await json(await r.c.send(r.c.handlers.configuration as Handler, "GET", "/api/admin/configuration"))).data.readiness as { requiredReady: boolean; requiredOpen: number; items: { id: string; state: string; detail: string }[] };
  const before = await read();
  const item = (rd: typeof before, id: string) => rd.items.find((x) => x.id === id)!;
  assert.equal(before.requiredReady, false);
  assert.equal(item(before, "seller_details").state, "missing", "nothing was invented: the settings are empty");
  assert.match(item(before, "seller_details").detail, /legal name, address, support email/);
  assert.equal(item(before, "legal_texts").state, "missing", "the legal texts are placeholders");
  assert.equal(item(before, "database").state, "ready");
  assert.equal(JSON.stringify(before).includes("SUPERSECRET"), false);
  // the owner fills the settings in: that line (and only that line) turns ready
  const patch = await r.c.send(r.c.handlers.settingsPatch as Handler, "PATCH", "/api/admin/settings", { body: { legalName: "Example Trading Ltd", address: "1 Example Road", supportEmail: "help@example.test" } });
  assert.equal(patch.status, 200);
  const after = await read();
  assert.equal(item(after, "seller_details").state, "ready");
  assert.equal(item(after, "legal_texts").state, "missing", "settings do not approve legal text");
  assert.equal(after.requiredOpen, before.requiredOpen - 1);
});

test("the dashboard reports truthful zeros on an empty database, and counts only what exists", async () => {
  const { c } = await staff();
  const empty = (await json(await c.send(c.handlers.dashboard as Handler, "GET", "/api/admin/dashboard"))).data.counts;
  assert.deepEqual(empty.catalogue, { total: 0, reference: 0, commercial: 0, active: 0, unpriced: 0, unavailable: 0, pendingReview: 0 });
  assert.deepEqual(empty.supply, { suppliers: 0, activeSuppliers: 0, confirmedAgreements: 0, mappings: 0, mapped: 0, unmapped: 0 });
  assert.deepEqual(empty.commerce, { openCarts: 0, orders: 0, pendingPayments: 0, fulfilledOrders: 0, payments: 0 });
  assert.deepEqual(empty.licences, { total: 0, available: 0, reserved: 0, assigned: 0, delivered: 0, invalid: 0 });
  await ref("d1");
  await ref("d2");
  await createVariant(t.db, { key: "d3", origin: "commercial", status: "active" });
  const now = (await json(await c.send(c.handlers.dashboard as Handler, "GET", "/api/admin/dashboard"))).data.counts;
  assert.deepEqual([now.catalogue.total, now.catalogue.reference, now.catalogue.commercial, now.catalogue.active, now.catalogue.unpriced], [3, 2, 1, 1, 2]);
});

test("the audit log is append-only in the database, filterable, and holds no secret", async () => {
  const r = await root();
  const a = r.c;
  await a.send(a.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body: { slug: "aud-1", name: "Audit One" } });
  await a.send(a.handlers.categoryPost as Handler, "POST", "/api/admin/categories", { body: { slug: "aud-cat", name: "Audit Cat" } });
  await a.send(a.handlers.supplierPost as Handler, "POST", "/api/admin/suppliers", { body: { slug: "aud-sup", name: "Audit Sup", type: "supplier" } });
  const all = await json(await a.send(a.handlers.audit as Handler, "GET", "/api/admin/audit"));
  assert.equal(all.meta.total, 4); // three changes and the sign-in that made them
  assert.deepEqual(all.data.map((x: { action: string }) => x.action), ["supplier.create", "category.create", "publisher.create", "admin.login"]); // newest first
  const filtered = async (qs: string) => (await json(await a.send(a.handlers.audit as Handler, "GET", `/api/admin/audit?${qs}`))).data.length as number;
  assert.equal(await filtered("action=publisher.create"), 1);
  assert.equal(await filtered("action=publisher."), 1); // prefix
  assert.equal(await filtered("entity=Category"), 1);
  assert.equal(await filtered(`admin=${r.id}`), 4);
  assert.equal(await filtered("admin=someone-else"), 0);
  assert.equal(await filtered("from=2000-01-01&to=2000-01-02"), 0);
  assert.equal(await filtered("from=2000-01-01"), 4);
  assert.equal(await filtered("pageSize=2"), 2);
  assert.equal((await json(await a.send(a.handlers.audit as Handler, "GET", "/api/admin/audit?pageSize=2&page=2"))).data.length, 2);
  assert.equal(await filtered("pageSize=100000"), 4); // clamped, not honoured

  // history cannot be rewritten or removed by SQL either
  await assert.rejects(t.sql(`UPDATE "AdminAuditLog" SET action = 'x'`), /append-only/);
  await assert.rejects(t.sql(`DELETE FROM "AdminAuditLog"`), /append-only/);
  assert.equal(await t.db.adminAuditLog.count(), 4);
  // the table has no foreign key to administrators: the record outlives the account
  await t.db.authSession.deleteMany({ where: { adminId: r.id } });
  await t.db.adminUser.delete({ where: { id: r.id } });
  assert.equal(await t.db.adminAuditLog.count(), 4);
  // the sign-in row names the method used ("password"), which is a label, not a credential; everything else is scanned
  assert.equal(JSON.stringify(await t.db.adminAuditLog.findMany()).replace(/"method":"(password|totp|recovery)"/g, "").match(/password|scrypt|token|secret/i), null);
});

test("an audit record and the change it describes commit or fail together", async () => {
  const { c } = await root();
  // a failing mutation writes nothing
  await c.send(c.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body: { slug: "tx-1", name: "One" } });
  assert.equal((await c.send(c.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body: { slug: "tx-1", name: "Two" } })).status, 409);
  assert.equal(await t.db.publisher.count(), 1);
  assert.equal(await t.db.adminAuditLog.count(), 2); // the sign-in and the one committed change
  // and if the audit insert itself fails, the change is rolled back
  await t.sql(`CREATE OR REPLACE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END; $$`);
  await t.sql(`CREATE TRIGGER fail_audit BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW EXECUTE FUNCTION fail_audit()`);
  try {
    const res = await c.send(c.handlers.publisherPost as Handler, "POST", "/api/admin/publishers", { body: { slug: "tx-2", name: "Three" } });
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.deepEqual(Object.keys(JSON.parse(text).error).sort(), ["code", "message"]);
    assert.equal(text.includes("audit unavailable"), false); // no database message leaks
  } finally {
    await t.sql(`DROP TRIGGER fail_audit ON "AdminAuditLog"`);
  }
  assert.equal(await t.db.publisher.count({ where: { slug: "tx-2" } }), 0);
  assert.equal(await t.db.adminAuditLog.count(), 2); // the sign-in and the one committed change
});

// =============================== lists: bounds, sorting, performance ===============================

test("lists are bounded and sorted on the server; unknown filters are ignored", async () => {
  const { c } = await staff();
  for (let i = 0; i < 12; i++) await createVariant(t.db, { key: `l${String(i).padStart(2, "0")}`, name: `Item ${String(i).padStart(2, "0")}`, origin: i % 2 ? "commercial" : "reference", status: i % 2 ? "draft" : "inactive", priceCents: null, supplier: "none" });
  const get = async (qs: string) => json(await c.send(c.handlers.products as Handler, "GET", `/api/admin/products${qs}`));
  const page1 = await get("?pageSize=5");
  assert.deepEqual([page1.data.length, page1.meta.total, page1.meta.pageCount], [5, 12, 3]);
  assert.deepEqual((await get("?pageSize=5&page=3")).data.map((x: { name: string }) => x.name), ["Item 10", "Item 11"]);
  assert.deepEqual((await get("?pageSize=5&page=99")).data, []);
  assert.deepEqual((await get("?sort=name&dir=desc&pageSize=2")).data.map((x: { name: string }) => x.name), ["Item 11", "Item 10"]);
  assert.equal((await get("?origin=commercial")).meta.total, 6);
  assert.equal((await get("?origin=commercial&status=draft&price=unpriced")).meta.total, 6);
  assert.equal((await get("?price=priced")).meta.total, 0);
  assert.equal((await get("?q=item 03")).meta.total, 1);
  assert.equal((await get("?sort=passwordHash&status=hacked&origin=%27%3B--&pageSize=abc")).meta.total, 12); // junk is ignored, not passed on
  assert.equal((await get("?pageSize=100000")).meta.pageSize, 100);
  const line = page1.data[0];
  assert.deepEqual(Object.keys(line).sort(), ["availability", "catalogueProductId", "category", "familyCode", "familyId", "id", "name", "origin", "price", "priceState", "publisher", "readiness", "resaleAuthorised", "sku", "slug", "status", "stockQuantity", "subcategory", "updatedAt", "variantLabel"]);
});

test("list queries do not grow with the number of rows (no N+1)", async () => {
  const counted = new PrismaClient({ adapter: new PrismaPg({ connectionString: t.url, max: 3 }), log: [{ emit: "event", level: "query" }] });
  let queries = 0;
  (counted as unknown as { $on: (e: "query", cb: () => void) => void }).$on("query", () => queries++);
  try {
    const paging = { page: 1, pageSize: 25 };
    const measure = async () => {
      const out: Record<string, number> = {};
      for (const [name, run] of Object.entries({
        products: () => listProducts(counted, {}, paging, "name", "asc"),
        pricing: () => listPricing(counted, {}, paging, "name", "asc", NOW),
        orders: () => listOrders(counted, {}, paging, "created", "desc"),
        customers: () => listCustomers(counted, {}, paging, "created", "desc"),
        licences: () => listLicences(counted, {}, paging),
      })) {
        queries = 0;
        await run();
        out[name] = queries;
      }
      return out;
    };
    for (let i = 0; i < 3; i++) await createVariant(t.db, { key: `n${i}`, origin: "commercial" });
    const small = await measure();
    for (let i = 3; i < 25; i++) await createVariant(t.db, { key: `n${i}`, origin: "commercial" });
    const large = await measure();
    assert.deepEqual(large, small, "the number of queries must not depend on the number of rows");
    assert.ok(small.products <= 12 && small.pricing <= 12 && small.orders <= 4 && small.customers <= 4 && small.licences <= 5, JSON.stringify(small)); // a small constant per list, whatever the page holds
  } finally {
    await counted.$disconnect();
  }
});

test("commerce stays off: nothing in the admin API turns it on, and reference products stay non-orderable", async () => {
  const r = await root();
  const v = await ref("off");
  const p = await json(await r.c.send(r.c.handlers.productGet as Handler, "GET", `/api/admin/products/${v.id}`, { params: { id: v.id } }));
  assert.deepEqual([p.data.product.origin, p.data.product.status, p.data.product.resaleAuthorised, p.data.product.priceState, p.data.product.readiness], ["reference", "inactive", false, "unpriced", "reference_only"]);
  const cfg = await json(await r.c.send(r.c.handlers.configuration as Handler, "GET", "/api/admin/configuration"));
  assert.equal(cfg.data.commerce.enabled, false);
  assert.equal(await t.db.supplier.count() + (await t.db.licenceInventory.count()) + (await t.db.order.count()) + (await t.db.payment.count()), 0);
});
