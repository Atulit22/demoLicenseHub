// Admin unit tests: pure rules, parsers, audit hygiene, the permission matrix, the configuration report and the
// source-tree rules that keep the admin application inside its architecture. No database needed.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { centsToInput, formatMoney, parseMoneyInput, rangeText } from "../../lib/admin/format";
import { ADMIN_NAV, navFor } from "../../lib/admin/nav";
import { queryString } from "../../lib/admin/url";
import { permissionsOf, ROLE_PERMISSIONS } from "../auth/permissions";
import { PERMISSIONS } from "../auth/types";
import { diffFields, safeMetadata } from "./audit";
import { describeConfig } from "./config";
import { dateParam, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, parsePage, paged } from "./paging";
import * as parse from "./parse";
import { AdminRuleError, checkAdminChange, checkAvailabilityChange, checkCustomerStatus, checkLicenceDisable, checkMapping, checkPriceChange, checkStatusChange, checkSubcategoryBelongs, parsePriceInput } from "./rules";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");
const files = (dir: string, ext = /\.(ts|tsx)$/): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(n) ? [p] : [];
  });
const rel = (f: string) => relative(ROOT, f).replaceAll("\\", "/");
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const throwsRule = (fn: () => void, codeName: string) => assert.throws(fn, (e) => e instanceof AdminRuleError && e.code === codeName);

// ---------- permissions ----------

test("the role matrix: admin is day-to-day and read-only on money; super_admin holds every permission", () => {
  assert.deepEqual([...ROLE_PERMISSIONS.super_admin].sort(), [...PERMISSIONS].sort());
  const admin = permissionsOf("admin");
  for (const p of ["pricing:write", "supplier:write", "supplier:map", "catalogue:approve", "catalogue:delete", "settings:read", "settings:manage", "admins:read", "admins:manage", "audit:read"] as const) {
    assert.equal(admin.includes(p), false, `admin must not hold ${p}`);
  }
  for (const p of ["dashboard:read", "catalogue:read", "catalogue:write", "pricing:read", "supplier:read", "orders:read", "payments:read", "customers:read", "customers:manage", "licences:read"] as const) {
    assert.equal(admin.includes(p), true, `admin should hold ${p}`);
  }
  assert.deepEqual(permissionsOf(undefined), []);
});

test("every navigation entry names a real permission, and a role sees only what it holds", () => {
  const all = ADMIN_NAV.flatMap((g) => g.items);
  for (const i of all) assert.ok((PERMISSIONS as readonly string[]).includes(i.permission), `${i.href}: ${i.permission}`);
  const adminLinks = navFor(permissionsOf("admin")).flatMap((g) => g.items.map((i) => i.href));
  assert.equal(adminLinks.includes("/admin/audit"), false);
  assert.equal(adminLinks.includes("/admin/configuration"), false);
  assert.equal(adminLinks.includes("/admin/admin-users"), false);
  assert.equal(adminLinks.includes("/admin/products"), true);
  assert.equal(navFor(permissionsOf("super_admin")).flatMap((g) => g.items).length, all.length);
  assert.deepEqual(navFor([]), []);
});

// ---------- domain rules ----------

test("a reference product can never be activated or put into review; a commercial one needs approval to go active", () => {
  throwsRule(() => checkStatusChange({ origin: "reference", status: "inactive" }, "active"), "reference_only");
  throwsRule(() => checkStatusChange({ origin: "reference", status: "inactive" }, "pending_review"), "reference_only");
  assert.deepEqual(checkStatusChange({ origin: "reference", status: "inactive" }, "discontinued"), { needsApproval: false });
  assert.deepEqual(checkStatusChange({ origin: "commercial", status: "draft" }, "active"), { needsApproval: true });
  assert.deepEqual(checkStatusChange({ origin: "commercial", status: "active" }, "active"), { needsApproval: false });
  assert.deepEqual(checkStatusChange({ origin: "commercial", status: "active" }, "inactive"), { needsApproval: false });
});

test("availability: always allowed to restrict, 'in stock' only for a commercial product covered by an authorised supplier", () => {
  for (const next of ["unavailable", "out_of_stock", "unknown"] as const) checkAvailabilityChange({ origin: "reference", resaleAuthorised: false }, next);
  for (const next of ["in_stock", "low_stock"] as const) {
    throwsRule(() => checkAvailabilityChange({ origin: "reference", resaleAuthorised: true }, next), "reference_only");
    throwsRule(() => checkAvailabilityChange({ origin: "commercial", resaleAuthorised: false }, next), "not_permitted");
    checkAvailabilityChange({ origin: "commercial", resaleAuthorised: true }, next);
  }
});

test("price input: whole cents only, no float, list price must be a real reduction, Tresbizz prices only for commercial records", () => {
  const ok = parsePriceInput({ currency: "EUR", referencePriceCents: 5900, sellingPriceCents: 4990, listPriceCents: 5500, taxInclusive: false });
  assert.deepEqual(ok.ok && ok.value, { currency: "EUR", referencePriceCents: 5900, sellingPriceCents: 4990, listPriceCents: 5500, taxInclusive: false });
  for (const bad of [
    { currency: "EUR", sellingPriceCents: 49.9, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: -1, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: "4990", taxInclusive: false },
    { currency: "EUR", sellingPriceCents: 0, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: 1e12, taxInclusive: false },
    { currency: "eur", sellingPriceCents: 100, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: 100 },
    { currency: "EUR", listPriceCents: 100, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: 500, listPriceCents: 500, taxInclusive: false },
    { currency: "EUR", sellingPriceCents: 500, listPriceCents: 400, taxInclusive: false },
  ]) assert.equal(parsePriceInput(bad).ok, false, JSON.stringify(bad));
  const refOnly = { currency: "EUR", referencePriceCents: 5900, sellingPriceCents: null, listPriceCents: null, taxInclusive: false };
  checkPriceChange({ origin: "reference" }, refOnly);
  throwsRule(() => checkPriceChange({ origin: "reference" }, { ...refOnly, sellingPriceCents: 4990 }), "reference_only");
  checkPriceChange({ origin: "commercial" }, { ...refOnly, sellingPriceCents: 4990 });
});

test("supplier mapping: needs a SKU and a product when mapped, and only a commercial product can be mapped", () => {
  const base = { supplierId: "s", supplierSku: "SKU-1", variantId: "v", mappingStatus: "mapped" as const };
  checkMapping(base, { origin: "commercial" });
  throwsRule(() => checkMapping(base, { origin: "reference" }), "reference_only");
  throwsRule(() => checkMapping(base, null), "not_found");
  throwsRule(() => checkMapping({ ...base, variantId: null }, null), "invalid_mapping");
  throwsRule(() => checkMapping({ ...base, mappingStatus: "unmapped" }, { origin: "commercial" }), "invalid_mapping");
  throwsRule(() => checkMapping({ ...base, supplierSku: "  " }, { origin: "commercial" }), "invalid_mapping");
  checkMapping({ ...base, variantId: null, mappingStatus: "rejected" }, null);
});

test("hierarchy: a subcategory must belong to the category", () => {
  checkSubcategoryBelongs("c1", { categoryId: "c1" });
  checkSubcategoryBelongs("c1", null);
  throwsRule(() => checkSubcategoryBelongs("c1", { categoryId: "c2" }), "invalid_hierarchy");
});

test("administrators: nobody changes themselves, and the last active super administrator is protected", () => {
  const target = { id: "t", role: "super_admin" as const, status: "active" as const };
  throwsRule(() => checkAdminChange({ actorId: "t", target, role: "super_admin", activeSuperAdmins: 2 }), "self_change");
  throwsRule(() => checkAdminChange({ actorId: "a", target, role: "admin", activeSuperAdmins: 1 }), "last_super_admin");
  throwsRule(() => checkAdminChange({ actorId: "a", target, status: "disabled", activeSuperAdmins: 1 }), "last_super_admin");
  checkAdminChange({ actorId: "a", target, role: "admin", activeSuperAdmins: 2 });
  checkAdminChange({ actorId: "a", target: { id: "t", role: "admin", status: "active" }, role: "super_admin", activeSuperAdmins: 1 });
  checkAdminChange({ actorId: "a", target: { id: "t", role: "admin", status: "active" }, status: "disabled", activeSuperAdmins: 1 });
});

test("customers: suspend and reinstate only; a deleted account is final", () => {
  checkCustomerStatus("active", "suspended");
  checkCustomerStatus("suspended", "active");
  throwsRule(() => checkCustomerStatus("deleted", "active"), "not_permitted");
  throwsRule(() => checkCustomerStatus("active", "active"), "conflict");
});

// ---------- parsers ----------

test("a product patch cannot carry anything the server owns", () => {
  for (const field of ["id", "slug", "origin", "price", "sellingPriceCents", "unitPriceCents", "availability", "stockQuantity", "images", "sourceName", "variantId", "familyId", "priceBasis", "createdAt"]) {
    const r = parse.parseProductPatch({ name: "X", [field]: field === "price" ? 1 : "x" });
    assert.equal(r.ok, false, field);
  }
  const r = parse.parseProductPatch({ price: 1 });
  assert.equal(!r.ok && r.errors.some((e) => /calculated by the server/.test(e)), true);
  assert.equal(parse.parseProductPatch({}).ok, false); // nothing to change
  assert.equal(parse.parseProductPatch("not an object").ok, false);
});

test("a product patch keeps unknown values empty and validates what it is given", () => {
  const ok = parse.parseProductPatch({ licenceType: null, region: null, termMonths: null, devices: null, users: null, sku: "", variantLabel: "", features: ["a", "a", " b "], platforms: ["Windows"] });
  assert.deepEqual(ok.ok && ok.value, { licenceType: null, region: null, termMonths: null, devices: null, users: null, sku: null, variantLabel: null, features: ["a", "b"], platforms: ["Windows"] });
  const unlimited = parse.parseProductPatch({ devicesUnlimited: true });
  assert.deepEqual(unlimited.ok && unlimited.value, { devicesUnlimited: true, devices: null });
  assert.equal(parse.parseProductPatch({ devicesUnlimited: true, devices: 3 }).ok, false);
  for (const bad of [{ licenceType: "lifetime" }, { region: "MARS" }, { termMonths: -1 }, { termMonths: 1.5 }, { devices: "3" }, { sku: "has space" }, { taxClass: "21%" }, { status: "live" }, { features: "one" }, { name: "" }, { name: "x".repeat(201) }, { description: "x".repeat(8001) }]) {
    assert.equal(parse.parseProductPatch(bad).ok, false, JSON.stringify(bad));
  }
});

test("price, availability, supplier, mapping, customer and admin bodies are strict", () => {
  assert.equal(parse.parsePrice({ currency: "EUR", sellingPriceCents: 4990, taxInclusive: false, priceBasis: "publisher_reference" }).ok, false);
  assert.equal(parse.parsePrice({ currency: "EUR", sellingPriceCents: 4990, taxInclusive: false, total: 1 }).ok, false);
  assert.equal(parse.parsePrice({ currency: "EUR", sellingPriceCents: 4990, taxInclusive: false }).ok, true);
  assert.equal(parse.parseAvailability({ availability: "in_stock", stockQuantity: 999 }).ok, false);
  assert.equal(parse.parseAvailability({ availability: "plenty" }).ok, false);
  assert.equal(parse.parseSupplierUpdate({ agreementConfirmed: true }).ok, false); // an attestation is required
  assert.equal(parse.parseSupplierUpdate({ agreementConfirmed: true, attestation: true }).ok, true);
  assert.equal(parse.parseSupplierUpdate({ agreementConfirmed: false }).ok, true);
  assert.equal(parse.parseSupplierUpdate({ credentials: "x" }).ok, false);
  assert.equal(parse.parseSupplierCreate({ slug: "Bad Slug", name: "X", type: "supplier" }).ok, false);
  assert.equal(parse.parseSupplierCreate({ slug: "good-slug", name: "X", type: "supplier", active: true, agreementConfirmed: true }).ok, false);
  assert.equal(parse.parseMappingCreate({ supplierId: "s1", supplierSku: "A", variantId: null, mappingStatus: "unmapped" }).ok, true);
  assert.equal(parse.parseMappingCreate({ supplierId: "s1", supplierSku: "A", mappingStatus: "authorised" }).ok, false);
  assert.equal(parse.parseCost({ costCents: 3150, currency: "EUR" }).ok, true);
  assert.equal(parse.parseCost({ costCents: 31.5, currency: "EUR" }).ok, false);
  assert.equal(parse.parseCustomerStatus({ status: "deleted" }).ok, false);
  assert.equal(parse.parseCustomerStatus({ status: "suspended", email: "x@y.zz" }).ok, false);
  assert.equal(parse.parseAdminUserChange({ role: "root" }).ok, false);
  assert.equal(parse.parseAdminUserChange({ permissions: ["admins:manage"] }).ok, false);
  assert.equal(parse.parseAdminUserChange({}).ok, false);
  assert.equal(parse.parseAdminUserChange({ role: "admin" }).ok, true);
  assert.equal(parse.parseNamed({ slug: "ok", name: "N", description: "d" }, "create").ok, true);
  assert.equal(parse.parseNamed({ slug: "ok", name: "N" }, "update").ok, false); // slug is fixed after creation
});

test("list filters drop unknown values instead of passing them on, and paging is bounded", () => {
  const f = parse.productFilter({ status: "hacked", origin: "reference", price: "free", availability: "in_stock", q: "x".repeat(300), publisher: "../../etc", category: "cat_1" });
  assert.deepEqual([f.status, f.origin, f.priceState, f.availability, f.q?.length, f.publisherId, f.categoryId], [undefined, "reference", undefined, "in_stock", 100, undefined, "cat_1"]);
  assert.deepEqual(parse.productSort({ sort: "passwordHash", dir: "sideways" }), { sort: "name", dir: "asc" });
  assert.deepEqual(parse.productSort({ sort: "updated", dir: "desc" }), { sort: "updated", dir: "desc" });
  assert.deepEqual(parsePage({}), { page: 1, pageSize: DEFAULT_PAGE_SIZE });
  assert.deepEqual(parsePage({ page: "-3", pageSize: "100000" }), { page: 1, pageSize: MAX_PAGE_SIZE });
  assert.deepEqual(parsePage({ page: "abc", pageSize: "0" }), { page: 1, pageSize: DEFAULT_PAGE_SIZE });
  assert.equal(paged([], 101, { page: 1, pageSize: 25 }).pageCount, 5);
  assert.equal(paged([], 0, { page: 1, pageSize: 25 }).pageCount, 1);
  assert.equal(dateParam({ from: "2030-02-31x" }, "from"), undefined);
  assert.equal(dateParam({ to: "2030-01-31" }, "to", true)?.toISOString(), "2030-01-31T23:59:59.999Z");
  assert.deepEqual(parse.orderFilter({ status: "paid", payment: "bogus" }).paymentStatus, undefined);
  assert.equal(queryString({ a: "1", b: "", c: undefined }, { page: 2, a: undefined }), "?page=2");
});

// ---------- money display and input ----------

test("money is parsed and shown from whole cents without floating-point arithmetic", () => {
  assert.equal(parseMoneyInput("49.90"), 4990);
  assert.equal(parseMoneyInput("49,9"), 4990);
  assert.equal(parseMoneyInput("50"), 5000);
  assert.equal(parseMoneyInput("0.07"), 7);
  assert.equal(parseMoneyInput("1234567.89"), 123456789);
  for (const bad of ["", "abc", "-5", "1.234", "1e3", "1,000.00", " ", "12345678", "4.9.0"]) assert.equal(parseMoneyInput(bad), null, bad);
  assert.equal(parseMoneyInput("19.99")! + parseMoneyInput("0.01")!, 2000); // 0.1 + 0.2 style drift cannot happen
  assert.equal(centsToInput(7), "0.07");
  assert.equal(centsToInput(123456789), "1234567.89");
  assert.equal(centsToInput(null), "");
  assert.match(formatMoney(4990, "EUR"), /49\.90/);
  assert.equal(formatMoney(null, "EUR"), "—");
  assert.equal(rangeText(2, 25, 25, 138), "26–50 of 138");
  assert.equal(rangeText(1, 25, 0, 0), "0 of 0");
});

// ---------- audit hygiene ----------

test("audit metadata is cleaned of secrets, shortened and bounded", () => {
  const m = safeMetadata({ changes: { name: { from: "a", to: "b" } }, password: "hunter2", passwordHash: "scrypt$x", sessionToken: "t", licenceKey: "AAAA-BBBB", apiKey: "k", keyCiphertext: "v1.x", nested: { authorization: "Bearer z" }, long: "x".repeat(2000) });
  const text = JSON.stringify(m);
  for (const secret of ["hunter2", "scrypt$x", "AAAA-BBBB", "v1.x", "Bearer z"]) assert.equal(text.includes(secret), false, secret);
  assert.equal((m as { long: string }).long.length <= 501, true);
  assert.deepEqual((m as { changes: unknown }).changes, { name: { from: "a", to: "b" } });
  const huge = safeMetadata(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, "y".repeat(400)])));
  assert.equal((huge as { truncated?: boolean }).truncated, true);
  assert.deepEqual(safeMetadata(undefined), {});
});

test("diffFields reports only what changed, with before and after", () => {
  assert.deepEqual(diffFields({ a: 1, b: "x", c: null }, { a: 1, b: "y", c: null }, ["a", "b", "c"]), { b: { from: "x", to: "y" } });
  assert.deepEqual(diffFields({ a: 1 }, {}, ["a"]), {});
  assert.deepEqual(diffFields({ list: ["a"] }, { list: ["a"] }, ["list"]), {});
  assert.deepEqual(diffFields({ list: ["a"] }, { list: ["a", "b"] }, ["list"]), { list: { from: ["a"], to: ["a", "b"] } });
});

// ---------- configuration report ----------

test("the configuration report states what is set up and never contains a secret value", () => {
  // Dummy fixture, not a real credential: only the "sk_live_" prefix matters (it selects the stripe_live branch).
  const fakeLiveKey = ["sk", "live", "NOT-A-REAL-KEY"].join("_");
  const secrets = { PAYMENT_SECRET_KEY: fakeLiveKey, PAYMENT_WEBHOOK_SECRET: "whsec_SUPERSECRET", ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), DATABASE_URL: "postgresql://user:pa55word@db.internal:5432/prod", TAX_RULES_JSON: "[]", SMTP_URL: "smtps://mailer:sm7pPASS@smtp.internal:465", MAIL_FROM: "Shop <no-reply@example.test>" };
  const on = describeConfig({ NODE_ENV: "production", NEXT_PUBLIC_SITE_URL: "https://www.example.test", COMMERCE_ENABLED: "true", PAYMENT_PROVIDER: "stripe", ...secrets }, true);
  const text = JSON.stringify(on);
  for (const secret of [fakeLiveKey, "whsec_SUPERSECRET", "pa55word", "db.internal", "sm7pPASS", "smtp.internal", secrets.ENCRYPTION_KEY]) assert.equal(text.includes(secret), false, secret);
  assert.equal(on.payment.credentials, "configured");
  assert.equal(on.payment.providerImplementation, "stripe_live"); // the Stripe adapter answers for a live key
  assert.equal(on.email.delivery, "smtp");
  assert.equal(describeConfig({ PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "nonsense", PAYMENT_WEBHOOK_SECRET: "whsec_x" }, null).payment.credentials, "invalid");
  assert.equal(describeConfig({ NODE_ENV: "production", PAYMENT_PROVIDER: "fake", PAYMENT_WEBHOOK_SECRET: "x" }, null).payment.providerImplementation, "not_connected"); // the fake never answers in production
  assert.equal(on.commerce.control, "environment");
  const off = describeConfig({}, null);
  assert.deepEqual([off.commerce.requested, off.commerce.enabled, off.database.configured, off.payment.credentials, off.tax.rules, off.encryption.licenceKeyEncryption, off.email.delivery], [false, false, false, "not_configured", "not_configured", "not_configured", "not_connected"]);
  const half = describeConfig({ COMMERCE_ENABLED: "true" }, false);
  assert.deepEqual([half.commerce.requested, half.commerce.enabled], [true, false]);
  assert.ok(half.commerce.problems.length > 0);
  assert.equal(describeConfig({ TAX_RULES_JSON: "{not json" }, true).tax.rules, "invalid");
  assert.equal(describeConfig({ ENCRYPTION_KEY: "short" }, true).encryption.licenceKeyEncryption, "invalid");
});

test("commerce stays off in the example environment and in this repository", () => {
  const template = readFileSync(join(ROOT, ".env.example"), "utf8");
  assert.match(template, /^COMMERCE_ENABLED=(false)?$/m);
  assert.equal(/^COMMERCE_ENABLED=true/m.test(template), false);
  assert.equal(existsSync(join(ROOT, ".env")), false);
  assert.equal(describeConfig({ NEXT_PUBLIC_SITE_URL: "https://x.test" }, true).commerce.enabled, false);
});

// ---------- source-tree rules for the admin application ----------

test("every /api/admin route file serves a handler built by the admin API or the auth handlers (none is hand-rolled)", () => {
  const routes = files(join(SRC, "app", "api", "admin"), /route\.ts$/);
  assert.ok(routes.length >= 30);
  const offenders = routes.filter((f) => !/from "@\/server\/(admin\/api|services\/authHandlers|services\/adminAccountHandlers)"/.test(readFileSync(f, "utf8"))).map(rel);
  assert.deepEqual(offenders, []);
});

test("every handler of the admin API declares a permission and is admin-only", () => {
  const api = code(join(SRC, "server", "admin", "api.ts"));
  assert.match(api, /auth: "admin", commerce: "open"/); // the base wrapper
  // list(), detail() and mutate() each require a permission argument in their signature; so does every direct r({...}) call
  for (const m of api.matchAll(/\br\(\{ method: "(GET|POST|PATCH|DELETE)"([^}]*)\}/g)) assert.match(m[2], /permission(: "|,)/, m[0]); // shorthand only inside the list()/detail() helpers, whose callers are checked below
  for (const m of api.matchAll(/\b(?:list|detail)\(("[a-z]+:[a-z]+"|[a-z]+)/g)) assert.match(m[1], /^"[a-z]+:[a-z]+"$/, m[0]);
  for (const m of api.matchAll(/\bmutate(?:<[^>]*>)?\("(POST|PATCH|DELETE)", ("[^"]*")/g)) assert.match(m[2], /^"[a-z]+:[a-z]+"$/, m[0]);
  const used = new Set([...api.matchAll(/"([a-z]+:[a-z]+)"/g)].map((m) => m[1]).filter((v) => !v.startsWith("node:")));
  for (const p of used) assert.ok((PERMISSIONS as readonly string[]).includes(p), `unknown permission ${p}`);
});

test("every admin page passes through guard() with a permission, and no admin page or component touches the database", () => {
  const dir = join(SRC, "app", "admin", "(console)");
  const pages = files(dir, /page\.tsx$/);
  assert.ok(pages.length >= 25);
  const unguarded = pages.filter((f) => !/\bguard\(\s*"[a-z]+:[a-z]+"/.test(code(f))).map(rel);
  assert.deepEqual(unguarded, []);
  const everything = [...files(join(SRC, "app", "admin")), ...files(join(SRC, "components", "admin"))];
  assert.deepEqual(everything.filter((f) => /generated\/prisma|@prisma|db\/prisma|repositories\//.test(code(f))).map(rel), []);
  const clientFiles = files(join(SRC, "components", "admin"));
  assert.deepEqual(clientFiles.filter((f) => /@\/server|\.\.\/server/.test(code(f))).map(rel), []);
});

test("admin services and handlers reach the database only through repositories", () => {
  const offenders = files(join(SRC, "server", "admin"))
    .filter((f) => !/\.test\.ts$|\.integration\.ts$/.test(f) && !f.endsWith("pageAuth.ts"))
    .filter((f) => /^import (?!type)[^\n]*from "\.\.\/db\/prisma"|generated\/prisma/m.test(code(f)))
    .map(rel);
  assert.deepEqual(offenders, []);
});

test("no admin registration route exists, and the storefront is not nested under the admin layout", () => {
  const routeFiles = files(join(SRC, "app"), /(route|page)\.tsx?$/).map(rel);
  assert.equal(routeFiles.some((f) => /register-admin|admin\/(auth\/)?(register|signup)|admin-users\/new|admin\/new/i.test(f)), false);
  const root = readFileSync(join(SRC, "app", "layout.tsx"), "utf8");
  assert.equal(/SiteHeader|BasketProvider|AuthProvider/.test(root), false);
  assert.match(readFileSync(join(SRC, "app", "(store)", "layout.tsx"), "utf8"), /SiteHeader/);
});

test("the admin sign-in page and console are never indexable or cacheable", () => {
  assert.match(readFileSync(join(SRC, "app", "admin", "layout.tsx"), "utf8"), /index: false/);
  const config = readFileSync(join(ROOT, "next.config.ts"), "utf8");
  assert.match(config, /\/api\/admin\/:path\*/);
  assert.match(config, /no-store/);
  assert.match(readFileSync(join(SRC, "proxy.ts"), "utf8"), /\/admin\/login/);
});

test("only an available licence key can be disabled; reserved and sold keys and repeats are refused with a reason", () => {
  checkLicenceDisable("available");
  const code = (s: string) => { try { checkLicenceDisable(s); return "ok"; } catch (e) { return (e as AdminRuleError).code; } };
  assert.deepEqual(["reserved", "assigned", "delivered"].map(code), ["not_permitted", "not_permitted", "not_permitted"]);
  assert.deepEqual(["invalid", "revoked"].map(code), ["conflict", "conflict"]);
});

test("the disable request needs confirm:true and a reason, and refuses anything else", () => {
  assert.deepEqual(parse.parseLicenceDisable({ confirm: true, reason: "  Recalled by supplier " }), { ok: true, value: { reason: "Recalled by supplier" } });
  for (const bad of [null, {}, { reason: "abc" }, { confirm: true }, { confirm: "true", reason: "abc" }, { confirm: true, reason: "ab" }, { confirm: true, reason: "abc", key: "x" }, { confirm: true, reason: "a".repeat(201) }]) {
    assert.equal(parse.parseLicenceDisable(bad).ok, false, JSON.stringify(bad));
  }
});

test("a licence report decision needs a confirmation, one of three decisions and a note for the customer, and nothing else", () => {
  assert.deepEqual(parse.parseLicenceReportDecision({ confirm: true, decision: "replace", note: "  Replaced with a new key. ", replacementInventoryId: "inv_1" }), { ok: true, value: { decision: "replace", note: "Replaced with a new key.", replacementInventoryId: "inv_1" } });
  // manual fulfilment: a replacement is named by the staff member, never picked by the system; the other decisions carry no key
  assert.equal(parse.parseLicenceReportDecision({ confirm: true, decision: "replace", note: "A note for you" }).ok, false, "replace without a chosen key");
  assert.equal(parse.parseLicenceReportDecision({ confirm: true, decision: "replace", note: "A note for you", replacementInventoryId: "has space" }).ok, false);
  for (const d of ["invalidate", "decline"]) {
    assert.equal(parse.parseLicenceReportDecision({ confirm: true, decision: d, note: "A note for you" }).ok, true, d);
    assert.equal(parse.parseLicenceReportDecision({ confirm: true, decision: d, note: "A note for you", replacementInventoryId: "inv_1" }).ok, false, `${d} must not carry a key`);
  }
  for (const bad of [null, {}, { decision: "replace", note: "A note for you" }, { confirm: "true", decision: "replace", note: "A note for you" }, { confirm: true, decision: "refund", note: "A note for you" }, { confirm: true, decision: "replace" }, { confirm: true, decision: "replace", note: "no" }, { confirm: true, decision: "replace", note: "a".repeat(1001) }, { confirm: true, decision: "replace", note: "A note for you", key: "x" }]) {
    assert.equal(parse.parseLicenceReportDecision(bad).ok, false, JSON.stringify(bad));
  }
});

test("the import request carries provenance only as a validated set: cost and currency together, whole non-negative cents, nothing forged", () => {
  const base = { mode: "commit", format: "txt", content: "KEY-0001", product: "SKU" };
  const good = parse.parseLicenceImport({ ...base, purchaseReference: " INV-9 ", acquisitionCostCents: 1250, currency: "EUR", sourceName: "keys.txt" });
  assert.deepEqual(good.ok && { ref: good.value.purchaseReference, cost: good.value.acquisitionCostCents, cur: good.value.currency, file: good.value.sourceName }, { ref: "INV-9", cost: 1250, cur: "EUR", file: "keys.txt" });
  const bare = parse.parseLicenceImport(base);
  assert.deepEqual(bare.ok && [bare.value.purchaseReference, bare.value.acquisitionCostCents, bare.value.currency], [undefined, undefined, undefined]);
  for (const bad of [{ acquisitionCostCents: 5 }, { currency: "EUR" }, { acquisitionCostCents: -1, currency: "EUR" }, { acquisitionCostCents: 0.5, currency: "EUR" }, { acquisitionCostCents: 5, currency: "eur" }, { purchaseReference: "x".repeat(101) }, { batchId: "x" }, { importedById: "x" }]) {
    assert.equal(parse.parseLicenceImport({ ...base, ...bad }).ok, false, JSON.stringify(bad));
  }
});
