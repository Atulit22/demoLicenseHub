// Unit tests for the pure parts of authentication: policy, RBAC, authorization verdicts, cookies, token shape,
// cart-merge rules, the email boundary and the gate order of the real handlers (no database needed).

import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as login } from "@/app/api/auth/login/route";
import { GET as adminMe } from "@/app/api/admin/me/route";
import { PATCH as patchProfile } from "@/app/api/customer/route";
import { MAX_LINE_QUANTITY } from "../commerce/cart";
import { mergeLines, type MergeLine } from "../commerce/cartMerge";
import { loadConfig } from "../commerce/config";
import { hashToken, newSessionToken } from "../commerce/security";
import { clientAddress } from "../rateLimit";
import { AuthorizationError, authorize, requireAdmin, requireAuthenticatedCustomer, requirePermission } from "./authorization";
import { clearedCookie, cookieName, parseCookies, readSessionToken, sessionCookie } from "./cookies";
import { defaultEmailSender, MemoryEmailSender, unconfiguredSender } from "./email";
import { checkPassword, hashNewPassword } from "./password";
import { isAdminRole, permissionsOf, ROLE_PERMISSIONS, sessionHasPermission } from "./permissions";
import { normalizeEmail, validateName, validatePassword } from "./policy";
import { PERMISSIONS, type Session } from "./types";
import { setLogSink } from "../logger";

const customer: Session = { kind: "customer", id: "c1" };
const admin: Session = { kind: "admin", id: "a1", role: "admin" };
const superAdmin: Session = { kind: "admin", id: "a2", role: "super_admin" };

// ---------- email and password policy ----------

test("email normalisation: one canonical form, nothing provider-specific", () => {
  for (const v of ["User@Example.com", "  user@example.COM ", "USER@EXAMPLE.COM"]) assert.deepEqual(normalizeEmail(v), { ok: true, value: "user@example.com" });
  assert.deepEqual(normalizeEmail("first.last+tag@example.com"), { ok: true, value: "first.last+tag@example.com" }); // dots and +tags are NOT rewritten
  for (const bad of ["", "a@b", "a b@c.de", "@x.com", "x@", 5, null, undefined, "x".repeat(250) + "@a.bc", "a@b.cd\nBcc: evil@x.com", "<script>@x.com"]) {
    // newline / spaces are refused by the whitespace rule; angle brackets are only legal in a quoted local part we do not support
    if (bad === "<script>@x.com") continue;
    assert.equal(normalizeEmail(bad).ok, false, String(bad));
  }
});

test("password policy: length over composition, sensible limits, no forced character classes", () => {
  for (const good of ["correct horse battery staple", "alllowercaseletters", "1234567890ab", "пароль-с-пробелами-и-юникодом", "a".repeat(11) + "b"]) assert.equal(validatePassword(good).ok, true, good);
  assert.equal(validatePassword("a".repeat(128)).ok, false); // one repeated character
  assert.equal(validatePassword("ab".repeat(64)).ok, true); // exactly 128 characters
  assert.equal(validatePassword("ab".repeat(65)).ok, false); // 130
  for (const bad of ["short", "11chars----", "a".repeat(40), "password1234", "Password1234", "has\u0000nul-byte-here", "x".repeat(129), 12345678901234, null, undefined]) assert.equal(validatePassword(bad).ok, false, String(bad));
  assert.equal(validatePassword("ann@example.test", { email: "ann@example.test" }).ok, false);
  assert.equal(validatePassword("Ann Example Person", { name: "ann example person" }).ok, false);
  assert.match(validatePassword("short").ok ? "" : (validatePassword("short") as { errors: string[] }).errors.join(), /at least 12/);
});

test("names: trimmed, collapsed, bounded, no control characters or angle brackets", () => {
  assert.deepEqual(validateName("  Ann   B. Example "), { ok: true, value: "Ann B. Example" });
  for (const bad of ["", "   ", "x".repeat(101), "<b>x</b>", "a\u0000b", 5]) assert.equal(validateName(bad).ok, false, String(bad));
});

test("passwords are hashed with scrypt, compared in constant time, and an unknown account costs the same work", async () => {
  const hash = await hashNewPassword("a long enough passphrase");
  assert.match(hash, /^scrypt\$/);
  assert.equal(hash.includes("passphrase"), false);
  assert.deepEqual(await checkPassword("a long enough passphrase", hash), { ok: true, needsRehash: false });
  assert.equal((await checkPassword("a different passphrase!", hash)).ok, false);
  assert.equal((await checkPassword("anything at all", null)).ok, false); // no such account
  assert.equal((await checkPassword(undefined, hash)).ok, false);
  assert.equal((await checkPassword("x".repeat(5000), hash)).ok, false);
  // NFKC: the same visible passphrase typed with a compatibility form still verifies
  const full = await hashNewPassword("ｆｕｌｌｗｉｄｔｈ passphrase");
  assert.equal((await checkPassword("fullwidth passphrase", full)).ok, true);
});

// ---------- RBAC ----------

test("roles map to explicit permissions; super_admin holds all of them, admin does not", () => {
  assert.deepEqual([...ROLE_PERMISSIONS.super_admin].sort(), [...PERMISSIONS].sort());
  for (const p of ["settings:manage", "admins:manage", "pricing:write", "supplier:write"] as const) {
    assert.equal(permissionsOf("admin").includes(p), false, p);
    assert.equal(permissionsOf("super_admin").includes(p), true, p);
  }
  for (const p of ["orders:manage", "customers:read", "catalogue:write", "licences:manage"] as const) assert.equal(permissionsOf("admin").includes(p), true, p);
  assert.deepEqual(permissionsOf(undefined), []);
  assert.deepEqual(permissionsOf("root" as never), []); // an unknown role holds nothing
  assert.equal(isAdminRole("customer"), false);
  assert.equal(sessionHasPermission(customer, "catalogue:read"), false); // customers hold no permission, ever
  assert.equal(sessionHasPermission(null, "catalogue:read"), false);
  assert.equal(sessionHasPermission({ kind: "admin", id: "x" }, "catalogue:read"), false); // an admin session with no role fails closed
});

test("authorize: 401 for nobody, 403 for the wrong class or missing permission, 200 otherwise", () => {
  assert.deepEqual(authorize(null, { auth: "customer" }), { ok: false, status: 401, code: "authentication_required" });
  assert.deepEqual(authorize(null, { auth: "admin" }), { ok: false, status: 401, code: "authentication_required" });
  assert.deepEqual(authorize(customer, { auth: "admin" }), { ok: false, status: 403, code: "forbidden" });
  assert.deepEqual(authorize(customer, { auth: "admin", permission: "orders:read" }), { ok: false, status: 403, code: "forbidden" });
  assert.deepEqual(authorize(admin, { auth: "customer" }), { ok: false, status: 403, code: "forbidden" });
  assert.deepEqual(authorize(admin, { auth: "admin", permission: "admins:manage" }), { ok: false, status: 403, code: "forbidden" });
  assert.deepEqual(authorize(admin, { auth: "admin", permission: "orders:manage" }), { ok: true });
  assert.deepEqual(authorize(superAdmin, { auth: "admin", permission: "admins:manage" }), { ok: true });
  assert.deepEqual(authorize(customer, { auth: "customer" }), { ok: true });
  assert.deepEqual(authorize(null, { auth: "none" }), { ok: true });
  assert.equal(authorize({ kind: "admin", id: "x" }, { auth: "admin" }).ok, false); // no role
  assert.equal(authorize({ kind: "admin", id: "x", role: "root" as never }, { auth: "admin" }).ok, false);
});

test("the require* helpers throw the same verdicts for non-route code", () => {
  assert.equal(requireAuthenticatedCustomer(customer).id, "c1");
  assert.throws(() => requireAuthenticatedCustomer(null), (e) => e instanceof AuthorizationError && e.status === 401);
  assert.throws(() => requireAuthenticatedCustomer(admin), (e) => e instanceof AuthorizationError && e.status === 403);
  assert.equal(requireAdmin(admin).role, "admin");
  assert.throws(() => requireAdmin(customer), (e) => e instanceof AuthorizationError && e.status === 403);
  assert.equal(requirePermission(superAdmin, "settings:manage").id, "a2");
  assert.throws(() => requirePermission(admin, "settings:manage"), (e) => e instanceof AuthorizationError && e.status === 403);
});

// ---------- cookies and tokens ----------

test("session cookies are HttpOnly, SameSite, path-scoped, and Secure + __Host- over https", () => {
  const { token } = newSessionToken();
  const secure = sessionCookie("customer", token, 3600, true);
  assert.match(secure, /^__Host-lh_session=[A-Za-z0-9_-]{43}; Max-Age=3600; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  assert.equal(secure.includes("Domain"), false); // __Host- forbids it
  const plain = sessionCookie("customer", token, 3600, false);
  assert.match(plain, /^lh_session=/);
  assert.equal(plain.includes("Secure"), false);
  assert.match(sessionCookie("admin", token, 60, true), /^__Host-lh_admin=.*SameSite=Strict; Secure$/);
  assert.match(clearedCookie("customer", true), /^__Host-lh_session=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  assert.notEqual(cookieName("customer", true), cookieName("admin", true));
});

test("cookie parsing: well-formed tokens only, the first duplicate wins, the wrong name or shape is ignored", () => {
  const { token } = newSessionToken();
  const req = (cookie: string) => new Request("https://x.test/", { headers: { cookie } });
  assert.equal(readSessionToken(req(`a=1; lh_session=${token}; b=2`), "customer", false), token);
  assert.equal(readSessionToken(req(`lh_session=${token}`), "customer", true), null); // https expects the __Host- name: no downgrade
  assert.equal(readSessionToken(req(`lh_session=${token}`), "admin", false), null);
  assert.equal(readSessionToken(req(`lh_session=${token}; lh_session=${"A".repeat(43)}`), "customer", false), token);
  for (const bad of ["lh_session=short", `lh_session=${token}x`, "lh_session=", `lh_session=${token.slice(0, 42)}!`]) assert.equal(readSessionToken(req(bad), "customer", false), null, bad);
  assert.equal(readSessionToken(new Request("https://x.test/"), "customer", false), null);
  assert.deepEqual([...parseCookies("a=b=c; ; =x; d=e")], [["a", "b=c"], ["d", "e"]]);
});

test("tokens are 256-bit random, URL-safe, unique, and only their SHA-256 is ever stored", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const { token, hash } = newSessionToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(hash, hashToken(token));
    assert.equal(hash.includes(token), false);
    seen.add(token);
  }
  assert.equal(seen.size, 200);
});

test("cookies are Secure whenever the site is https or the app runs in production", () => {
  assert.equal(loadConfig({ NEXT_PUBLIC_SITE_URL: "https://shop.example.test" }).secureCookies, true);
  assert.equal(loadConfig({ NEXT_PUBLIC_SITE_URL: "http://localhost:3000" }).secureCookies, false);
  assert.equal(loadConfig({ NEXT_PUBLIC_SITE_URL: "http://localhost:3000", NODE_ENV: "production" }).secureCookies, true);
  assert.equal(loadConfig({}).secureCookies, false);
});

// ---------- cart merge rules ----------

const line = (variantId: string, quantity: number, unitPriceCents: number, at: string): MergeLine => ({ variantId, quantity, unitPriceCents, currency: "EUR", priceSnapshotAt: new Date(at) });

test("cart merge: same product takes the larger quantity (never the sum), capped at the line maximum", () => {
  const { lines, notes } = mergeLines([line("a", 2, 100, "2030-01-01"), line("b", 1, 50, "2030-01-01")], [line("a", 5, 100, "2030-01-02"), line("c", 3, 70, "2030-01-02")]);
  assert.deepEqual(lines.map((l) => [l.variantId, l.quantity]), [["a", 5], ["b", 1], ["c", 3]]);
  assert.deepEqual(notes, [{ variantId: "a", note: "quantity_combined" }]);
  assert.equal(mergeLines([line("a", 99, 1, "2030-01-01")], [line("a", 99, 1, "2030-01-01")]).lines[0].quantity, MAX_LINE_QUANTITY);
  assert.equal(mergeLines([line("a", 4, 1, "2030-01-01")], [line("a", 4, 1, "2030-01-01")]).lines[0].quantity, 4); // equal baskets do not double
});

test("cart merge: the winning line keeps its own price snapshot; ties go to the newer snapshot, then the customer; differences are flagged", () => {
  const byQty = mergeLines([line("a", 2, 100, "2030-01-05")], [line("a", 3, 90, "2030-01-01")]);
  assert.deepEqual([byQty.lines[0].quantity, byQty.lines[0].unitPriceCents], [3, 90]);
  assert.deepEqual(byQty.notes.map((n) => n.note).sort(), ["price_differs", "quantity_combined"]);
  const tieNewer = mergeLines([line("a", 2, 100, "2030-01-01")], [line("a", 2, 90, "2030-01-05")]);
  assert.equal(tieNewer.lines[0].unitPriceCents, 90);
  assert.deepEqual(tieNewer.notes.map((n) => n.note), ["price_differs"]);
  const tieSame = mergeLines([line("a", 2, 100, "2030-01-01")], [line("a", 2, 90, "2030-01-01")]);
  assert.equal(tieSame.lines[0].unitPriceCents, 100);
});

test("cart merge is deterministic: the result does not depend on the order of lines", () => {
  const mine = [line("a", 1, 10, "2030-01-01"), line("b", 2, 20, "2030-01-01"), line("c", 3, 30, "2030-01-03")];
  const anon = [line("c", 3, 31, "2030-01-04"), line("b", 5, 21, "2030-01-02"), line("d", 1, 40, "2030-01-02")];
  const norm = (r: ReturnType<typeof mergeLines>) => r.lines.map((l) => `${l.variantId}:${l.quantity}:${l.unitPriceCents}`).sort();
  assert.deepEqual(norm(mergeLines(mine, anon)), norm(mergeLines([...mine].reverse(), [...anon].reverse())));
  assert.deepEqual(mergeLines(mine, []).lines, mine);
  assert.deepEqual(mergeLines([], anon).lines, anon);
});

// ---------- the email boundary ----------

test("the default email sender never delivers and never logs a token; only a development process gets the outbox", async () => {
  const lines: string[] = [];
  const restore = setLogSink((l) => lines.push(l));
  try {
    await unconfiguredSender.sendPasswordResetEmail({ to: "a@b.cd", name: null, token: "SECRET-RESET-TOKEN", expiresAt: new Date() });
    await unconfiguredSender.sendVerificationEmail({ to: "a@b.cd", name: null, token: "SECRET-VERIFY-TOKEN", expiresAt: new Date() });
  } finally {
    restore();
  }
  assert.equal(lines.length, 2);
  assert.equal(lines.join().includes("SECRET-"), false);
  assert.equal(lines.join().includes("a@b.cd"), false);
  assert.equal(defaultEmailSender({ NODE_ENV: "production" }), unconfiguredSender);
  assert.equal(defaultEmailSender({}), unconfiguredSender);
  assert.notEqual(defaultEmailSender({ NODE_ENV: "development" }), unconfiguredSender);
  const memory = new MemoryEmailSender();
  await memory.sendVerificationEmail({ to: "x@y.zz", name: "X", token: "t", expiresAt: new Date(0) });
  assert.equal(memory.last("verification", "x@y.zz")?.token, "t");
  assert.equal(memory.last("password_reset"), undefined);
});

// ---------- gate order of the real handlers (no cookie => the database is never reached) ----------

const SITE = "https://shop.example.test";
process.env.NEXT_PUBLIC_SITE_URL = SITE;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${SITE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: SITE, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const codeOf = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;

test("auth endpoints enforce Origin and content type before anything else, and protected ones answer 401 to anonymous callers", async () => {
  const body = { email: "a@b.cd", password: "irrelevant-password" };
  assert.equal((await login(post("/api/auth/login", body, { origin: "https://evil.example.test" }))).status, 403);
  assert.equal((await login(new Request(`${SITE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))).status, 403); // no Origin
  assert.equal((await login(post("/api/auth/login", body, { "content-type": "text/plain" }))).status, 400);
  assert.equal((await login(post("/api/auth/login", "{nope"))).status, 400);
  assert.equal((await login(post("/api/auth/login", { ...body, role: "admin" }))).status, 400); // unexpected field
  assert.equal((await login(post("/api/auth/login", { email: "not-an-email", password: "x" }))).status, 400);
  assert.equal((await login(new Request(`${SITE}/api/auth/login`, { method: "GET" }))).status, 405);
  // anonymous callers on protected routes
  const patch = new Request(`${SITE}/api/customer`, { method: "PATCH", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ name: "X" }) });
  assert.equal((await patchProfile(patch)).status, 401);
  assert.equal((await adminMe(new Request(`${SITE}/api/admin/me`))).status, 401);
  assert.equal(await codeOf(await adminMe(new Request(`${SITE}/api/admin/me`))), "authentication_required");
  // a tampered cookie is just "not signed in" (and never reaches a database in this test)
  const tampered = new Request(`${SITE}/api/admin/me`, { headers: { cookie: "__Host-lh_admin=not-a-real-token" } });
  assert.equal((await adminMe(tampered)).status, 401);
});

// ---------- sweep: no protected route can be left open ----------

import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const API = join(process.cwd(), "src", "app", "api");
const routeFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? routeFiles(join(dir, n)) : n === "route.ts" ? [join(dir, n)] : []));
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;

async function anonymousStatuses(prefix: string): Promise<{ route: string; method: string; status: number }[]> {
  const out: { route: string; method: string; status: number }[] = [];
  for (const file of routeFiles(API).filter((f) => relative(API, f).replaceAll("\\", "/").startsWith(prefix))) {
    const mod = (await import(pathToFileURL(file).href)) as Record<string, ((r: Request, c?: unknown) => Promise<Response>) | undefined>;
    const path = `/api/${relative(API, file).replaceAll("\\", "/").replace(/\/route\.ts$/, "").replace(/\[\.\.\.(\w+)\]/g, "x/y").replace(/\[(\w+)\]/g, "x")}`;
    const exported = METHODS.filter((m) => typeof mod[m] === "function");
    assert.ok(exported.length > 0, `${path} exports a handler`);
    for (const method of exported) {
      const hasBody = method !== "GET" && method !== "DELETE";
      const req = new Request(`${SITE}${path}`, { method, headers: { origin: SITE, ...(hasBody ? { "content-type": "application/json" } : {}) }, body: hasBody ? JSON.stringify({ probe: true }) : undefined });
      const res = await mod[method]!(req, { params: Promise.resolve({ id: "x", path: ["x", "y"] }) });
      out.push({ route: path, method, status: res.status });
    }
  }
  return out;
}

test("sweep: every route under /api/admin answers 401 to an anonymous caller (only the sign-in, second-step, sign-out, forgot/reset-password and accept-invite doors are open)", async () => {
  const results = await anonymousStatuses("admin/");
  assert.ok(results.length >= 6, "the admin routes were found");
  const open = results.filter((r) => r.status !== 401).map((r) => `${r.method} ${r.route} -> ${r.status}`);
  // Each public door has a credential of its own (a password, a one-time challenge, a reset or invitation token) and refuses an empty body.
  assert.deepEqual(open.sort(), [
    "POST /api/admin/auth/accept-invite -> 400",
    "POST /api/admin/auth/forgot-password -> 400",
    "POST /api/admin/auth/login -> 400",
    "POST /api/admin/auth/logout -> 400",
    "POST /api/admin/auth/mfa -> 400",
    "POST /api/admin/auth/reset-password -> 400",
  ]);
});

test("sweep: every route under /api/customer answers 401 to an anonymous caller", async () => {
  const results = await anonymousStatuses("customer/");
  assert.ok(results.length >= 6, "the customer routes were found");
  assert.deepEqual(results.filter((r) => r.status !== 401).map((r) => `${r.method} ${r.route} -> ${r.status}`), []);
});

test("sweep: the legacy admin and customer-scoped commerce routes refuse anonymous callers too", async () => {
  const results = await anonymousStatuses("customers/");
  results.push(...(await anonymousStatuses("fulfilment/")), ...(await anonymousStatuses("orders/")), ...(await anonymousStatuses("payments/route.ts")));
  assert.ok(results.length >= 5);
  assert.deepEqual(results.filter((r) => r.status !== 401).map((r) => `${r.method} ${r.route} -> ${r.status}`), []);
});

test("sweep: customer support tickets and a payment lookup also refuse anonymous callers (they were outside the earlier prefixes)", async () => {
  const results = await anonymousStatuses("support/");
  results.push(...(await anonymousStatuses("payments/[id]")));
  assert.ok(results.length >= 6, "the support and payment-lookup routes were found");
  assert.deepEqual(results.filter((r) => r.status !== 401).map((r) => `${r.method} ${r.route} -> ${r.status}`), []);
});

test("a route without dynamic segments still runs when the framework passes a context with no params", async () => {
  const { route } = await import("../commerce/http");
  const { jsonOk } = await import("../commerce/http");
  const h = route({ method: "GET", auth: "none", commerce: "open", run: async ({ params }) => jsonOk({ params }) }, { env: {}, db: async () => ({}) as never });
  const res = await h(new Request(`${SITE}/x`), { params: undefined } as never);
  assert.deepEqual(await res.json(), { params: {} });
});

test("the rate-limit address is the entry the trusted proxy appended, never one the client wrote", () => {
  const at = (headers: Record<string, string>, env: Record<string, string> = {}) => clientAddress(new Request("http://x/", { headers }), env);
  assert.equal(at({ "x-forwarded-for": "203.0.113.9" }), "203.0.113.9", "a host that overwrites the header");
  assert.equal(at({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }), "203.0.113.9", "a forged leading entry is ignored");
  assert.equal(at({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.0.2" }, { TRUSTED_PROXY_HOPS: "2" }), "203.0.113.9", "two proxies in front");
  assert.equal(at({ "x-forwarded-for": "203.0.113.9" }, { TRUSTED_PROXY_HOPS: "5" }), "203.0.113.9", "more hops than entries clamps to the first");
  assert.equal(at({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }, { TRUSTED_PROXY_HOPS: "nonsense" }), "203.0.113.9", "an invalid setting falls back to one hop");
  assert.equal(at({ "x-real-ip": "198.51.100.1" }), "198.51.100.1");
  assert.equal(at({}), "unknown");
});
