// Authentication, sessions, RBAC and ownership, driven through the REAL route handlers against a real PostgreSQL.
// Nothing here uses the injected `x-test-session` authenticator: a request is signed in only by a session cookie
// issued by the sign-in endpoints, exactly as in production. The commerce switch is OFF unless a test says
// otherwise (and then only inside this isolated test database).

import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { createAdminAccount, setRole, setStatus } from "../auth/admin";
import { MemoryEmailSender } from "../auth/email";
import { cookieName } from "../auth/cookies";
import { SESSION_POLICY } from "../auth/session";
import { RESET_TTL_MS, VERIFICATION_TTL_MS } from "../auth/customer";
import { hashToken, verifyPassword } from "../commerce/security";
import { route } from "../commerce/http";
import { jsonOk } from "../commerce/http";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { seedReferenceCatalogue } from "../repositories/catalogueSeed";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createVariant, ENABLED_ENV, NOW, realAuthDeps, SITE } from "../testing/fixtures";
import { buildAdminApi } from "../admin/api";
import { buildAuthHandlers } from "./authHandlers";
import { buildHandlers } from "./handlers";

let t: TestDatabase;
let clock = NOW;
const logs: string[] = [];
const mail = new MemoryEmailSender();
const OFF_ENV = { ...ENABLED_ENV, COMMERCE_ENABLED: "false" };
const PW = "correct horse battery staple";

before(async () => {
  t = await startTestDatabase();
  setLogSink((line) => logs.push(line));
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  clock = NOW;
  logs.length = 0;
  mail.sent.length = 0;
});

const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

// ---------- a tiny browser: a cookie jar over the real handlers ----------

type H = ReturnType<typeof buildAuthHandlers> & ReturnType<typeof buildHandlers>;
const app = (env: Record<string, string | undefined> = OFF_ENV): H => {
  const deps = realAuthDeps(t.db, { env, now: () => clock, email: mail });
  return { ...buildHandlers(deps), ...buildAuthHandlers(deps) } as H;
};
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });

class Browser {
  jar = new Map<string, string>();
  last: Response | null = null;
  readonly h: H;
  constructor(h: H = app()) {
    this.h = h;
  }

  get cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  token(kind: "customer" | "admin" = "customer"): string | undefined {
    return this.jar.get(cookieName(kind, true));
  }
  req(method: string, path: string, o: { body?: unknown; origin?: string | null; headers?: Record<string, string>; noCookies?: boolean } = {}): Request {
    const headers: Record<string, string> = {
      ...(o.origin === null ? {} : { origin: o.origin ?? SITE }),
      ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(!o.noCookies && this.jar.size ? { cookie: this.cookieHeader } : {}),
      ...o.headers,
    };
    return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  }
  /** Sends a request and stores any cookies the response sets (a cleared cookie is removed, like a browser would). */
  async send(handler: (r: Request, c?: { params: Promise<Record<string, string>> }) => Promise<Response>, method: string, path: string, o: Parameters<Browser["req"]>[2] & { params?: Record<string, string> } = {}) {
    const res = await handler(this.req(method, path, o), o.params ? ctx(o.params) : undefined);
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split("; ");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value === "" || attrs.some((a) => a === "Max-Age=0")) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    this.last = res;
    return res;
  }
  register(email = "ann@example.test", name = "Ann Example", password = PW) {
    return this.send(this.h.register, "POST", "/api/auth/register", { body: { email, name, password } });
  }
  login(email = "ann@example.test", password = PW, headers?: Record<string, string>) {
    return this.send(this.h.login, "POST", "/api/auth/login", { body: { email, password }, headers });
  }
  me() {
    return this.send(this.h.session, "GET", "/api/auth/session");
  }
  profile() {
    return this.send(this.h.profileGet, "GET", "/api/customer");
  }
}

const customerCount = () => t.db.customer.count();
const sessionRows = () => t.db.authSession.findMany();

/** A registered, signed-in customer in its own browser. */
async function signedUp(email: string, h: H = app()): Promise<Browser> {
  const b = new Browser(h);
  const res = await b.register(email, "Test Person", PW);
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  return b;
}

async function makeAdmin(email: string, role: "admin" | "super_admin" = "admin", password = "an admin passphrase here") {
  const out = await createAdminAccount({ db: t.db, now: clock }, { email, name: "Test Admin", password, role });
  assert.equal(out.ok, true, JSON.stringify(out));
  return { email, password, id: (out as { admin: { id: string } }).admin.id };
}
async function adminBrowser(email = "boss@example.test", role: "admin" | "super_admin" = "admin") {
  const a = await makeAdmin(email, role);
  const b = new Browser();
  const res = await b.send(b.h.adminLogin, "POST", "/api/admin/auth/login", { body: { email: a.email, password: a.password } });
  assert.equal(res.status, 200);
  return { b, ...a };
}

// ========================= registration =========================

test("registration creates a signed-in customer: hashed password, HttpOnly Secure SameSite cookie, nothing sensitive in the response", async () => {
  const b = new Browser();
  const res = await b.register("Ann@Example.test", "  Ann   Example ", PW);
  assert.equal(res.status, 201);
  const body = await json(res);
  assert.deepEqual(Object.keys(body.customer).sort(), ["countryCode", "createdAt", "email", "emailVerified", "name", "phone"]);
  assert.deepEqual([body.customer.email, body.customer.name, body.customer.emailVerified], ["ann@example.test", "Ann Example", false]);
  const raw = JSON.stringify(body);
  for (const leak of ["passwordHash", "scrypt$", PW, "tokenHash"]) assert.equal(raw.includes(leak), false, leak);

  const cookie = res.headers.getSetCookie();
  assert.equal(cookie.length, 1);
  assert.match(cookie[0], /^__Host-lh_session=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  assert.equal(cookie[0].includes("Domain"), false);

  const row = await t.db.customer.findUniqueOrThrow({ where: { email: "ann@example.test" } });
  assert.match(row.passwordHash!, /^scrypt\$32768\$8\$3\$/);
  assert.equal(row.passwordHash!.includes(PW), false);
  assert.equal(await verifyPassword(PW, row.passwordHash!), true);
  assert.equal(row.emailVerifiedAt, null);
  assert.equal(row.status, "active");

  // the session is stored only as a hash; the raw token is the cookie and nowhere in the database
  const token = b.token()!;
  const sessions = await sessionRows();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].tokenHash, hashToken(token));
  assert.notEqual(sessions[0].tokenHash, token);
  assert.equal(JSON.stringify(await t.sql(`SELECT * FROM "AuthSession"`).then((r) => r.rows)).includes(token), false);
  assert.equal(sessions[0].customerId, row.id);
  assert.equal(sessions[0].adminId, null);
  assert.equal(sessions[0].expiresAt.getTime() - sessions[0].createdAt.getTime(), SESSION_POLICY.customer.absoluteMs);
});

test("registration normalises email: User@Example.com and user@example.com are one account", async () => {
  const a = new Browser();
  assert.equal((await a.register("User@Example.com")).status, 201);
  const dup = await new Browser().register("user@example.COM");
  assert.deepEqual([dup.status, (await json(dup)).error.code], [409, "email_taken"]);
  assert.equal(await customerCount(), 1);
  assert.equal((await t.db.customer.findFirstOrThrow()).email, "user@example.com");
  // and signing in works with any capitalisation
  assert.equal((await new Browser().login("USER@example.com")).status, 200);
  // the database refuses a mixed-case row even if the application were bypassed
  await assert.rejects(t.sql(`INSERT INTO "Customer"(id,email,"updatedAt") VALUES ('x','Mixed@Case.test', now())`), /Customer_email_lowercase/);
});

test("registration rejects invalid email, weak password, bad names and unexpected fields, and creates nothing", async () => {
  const b = new Browser();
  const bad: [string, Record<string, unknown>][] = [
    ["invalid email", { email: "not-an-email", name: "A", password: PW }],
    ["email with header injection", { email: "a@b.cd\r\nBcc: x@y.zz", name: "A", password: PW }],
    ["short password", { email: "a@b.cd", name: "A", password: "short" }],
    ["common password", { email: "a@b.cd", name: "A", password: "password1234" }],
    ["too-long password", { email: "a@b.cd", name: "A", password: "ab".repeat(70) }],
    ["password not a string", { email: "a@b.cd", name: "A", password: 123456789012 }],
    ["missing name", { email: "a@b.cd", password: PW }],
    ["markup in name", { email: "a@b.cd", name: "<script>alert(1)</script>", password: PW }],
    ["huge name", { email: "a@b.cd", name: "x".repeat(5000), password: PW }],
    ["role escalation", { email: "a@b.cd", name: "A", password: PW, role: "admin" }],
    ["isAdmin", { email: "a@b.cd", name: "A", password: PW, isAdmin: true }],
    ["pre-verified", { email: "a@b.cd", name: "A", password: PW, emailVerified: true, emailVerifiedAt: "2020-01-01" }],
    ["status", { email: "a@b.cd", name: "A", password: PW, status: "active" }],
    ["chosen id", { email: "a@b.cd", name: "A", password: PW, id: "attacker-chosen" }],
    ["password hash", { email: "a@b.cd", name: "A", password: PW, passwordHash: "x" }],
  ];
  for (const [label, body] of bad) {
    const res = await b.send(b.h.register, "POST", "/api/auth/register", { body });
    assert.equal(res.status, 400, label);
    assert.equal((await json(res)).error.code, "invalid_request", label);
    assert.equal(res.headers.getSetCookie().length, 0, label);
  }
  const arr = await b.send(b.h.register, "POST", "/api/auth/register", { body: [] });
  assert.equal(arr.status, 400);
  assert.equal(await customerCount(), 0);
  assert.equal((await sessionRows()).length, 0);
});

test("registration works while commerce is off and does not turn commerce on", async () => {
  const b = new Browser(app(OFF_ENV));
  assert.equal((await b.register()).status, 201);
  assert.equal((await b.me()).status, 200);
  for (const [handler, method, path, body] of [
    [b.h.cartCreate, "POST", "/api/cart", {}],
    [b.h.cartGet, "GET", "/api/cart", undefined],
    [b.h.cartItemsPost, "POST", "/api/cart/items", { variantId: "v1", quantity: 1 }],
    [b.h.ordersPost, "POST", "/api/orders", { billingAddress: ADDRESS, consent: CONSENT }],
    [b.h.paymentsPost, "POST", "/api/payments", { orderId: "o1" }],
  ] as const) {
    const res = await b.send(handler, method, path, { body, headers: { "idempotency-key": "idem-key-0001" } });
    assert.equal(res.status, 503, `${method} ${path}`);
    assert.equal((await json(res)).error.code, "commerce_disabled");
  }
  // reading one's own orders is not a commerce action: with ordering closed the list is simply empty (it is how bought licences are found)
  const own = await b.send(b.h.ordersGet, "GET", "/api/orders");
  assert.equal(own.status, 200);
  assert.deepEqual((await json(own)).orders, []);
  assert.deepEqual([await t.db.cart.count(), await t.db.order.count(), await t.db.payment.count(), await t.db.licenceInventory.count()], [0, 0, 0, 0]);
});

// ========================= sign in =========================

test("sign-in: valid credentials create a session; wrong password, unknown account and suspended account look identical", async () => {
  await (await signedUp("ann@example.test")).send(app().logout, "POST", "/api/auth/logout", { body: {} });
  const ok = new Browser();
  const res = await ok.login();
  assert.equal(res.status, 200);
  assert.equal((await json(res)).customer.email, "ann@example.test");
  assert.equal((await ok.me().then(json)).customer.email, "ann@example.test");

  const before = (await sessionRows()).length;
  const failures: Response[] = [];
  failures.push(await new Browser().login("ann@example.test", "the wrong passphrase!"));
  failures.push(await new Browser().login("nobody@example.test", PW));
  await t.db.customer.update({ where: { email: "ann@example.test" }, data: { status: "suspended" } });
  failures.push(await new Browser().login("ann@example.test", PW));
  await t.db.customer.update({ where: { email: "ann@example.test" }, data: { status: "deleted" } });
  failures.push(await new Browser().login("ann@example.test", PW));
  const bodies = await Promise.all(failures.map(async (f) => [f.status, JSON.stringify(await f.json()), f.headers.getSetCookie().length]));
  for (const b of bodies) assert.deepEqual(b, bodies[0]);
  assert.equal(bodies[0][0], 401);
  assert.equal(JSON.parse(bodies[0][1] as string).error.code, "invalid_credentials");
  assert.equal(/no account|not exist|suspend|wrong password|unknown/i.test(JSON.parse(bodies[0][1] as string).error.message), false);
  assert.equal((await sessionRows()).length, before); // no session was created by any failure
});

test("sign-in needs a password for an account that has none (the null hash can never be matched)", async () => {
  await t.db.customer.create({ data: { email: "nopass@example.test" } });
  const res = await new Browser().login("nopass@example.test", "anything at all here");
  assert.equal(res.status, 401);
  assert.equal((await new Browser().login("nopass@example.test", "")).status, 400);
});

test("sign-in rotates the session: the previous cookie is revoked, and an attacker-chosen cookie is never adopted (session fixation)", async () => {
  const b = await signedUp("ann@example.test");
  const first = b.token()!;
  assert.equal((await b.login()).status, 200);
  const second = b.token()!;
  assert.notEqual(first, second);
  // the old token no longer works
  const stale = new Browser();
  stale.jar.set(cookieName("customer", true), first);
  assert.equal((await stale.profile()).status, 401);
  assert.equal((await t.db.authSession.findUniqueOrThrow({ where: { tokenHash: hashToken(first) } })).revokedAt !== null, true);

  // fixation: the attacker plants a token of their choosing in the victim's browser, the victim signs in
  const planted = "A".repeat(43);
  const victim = new Browser();
  victim.jar.set(cookieName("customer", true), planted);
  assert.equal((await victim.login()).status, 200);
  assert.notEqual(victim.token(), planted);
  const attacker = new Browser();
  attacker.jar.set(cookieName("customer", true), planted);
  assert.equal((await attacker.profile()).status, 401);
  assert.equal(await t.db.authSession.count({ where: { tokenHash: hashToken(planted) } }), 0);
});

// ========================= sign out =========================

test("sign-out revokes the session in the database: the old cookie is rejected even if replayed", async () => {
  const b = await signedUp("ann@example.test");
  const token = b.token()!;
  assert.equal((await b.profile()).status, 200);
  const out = await b.send(b.h.logout, "POST", "/api/auth/logout", { body: {} });
  assert.equal(out.status, 200);
  assert.match(out.headers.getSetCookie()[0], /^__Host-lh_session=; Max-Age=0; Expires=.*HttpOnly; SameSite=Lax; Secure$/);
  assert.equal(b.token(), undefined);
  assert.notEqual((await t.db.authSession.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })).revokedAt, null);
  // an attacker (or the user's old tab) replaying the copied cookie
  const replay = new Browser();
  replay.jar.set(cookieName("customer", true), token);
  assert.equal((await replay.profile()).status, 401);
  assert.equal((await replay.me().then(json)).customer, null);
  // signing out twice, or without a session, is harmless
  assert.equal((await replay.send(replay.h.logout, "POST", "/api/auth/logout", { body: {} })).status, 200);
  assert.equal((await new Browser().send(app().logout, "POST", "/api/auth/logout", { body: {} })).status, 200);
});

// ========================= session validity =========================

test("sessions end by absolute expiry, idle timeout, revocation, account suspension, and a tampered cookie", async () => {
  const b = await signedUp("ann@example.test");
  const good = b.token()!;
  const withToken = (tok: string) => {
    const x = new Browser();
    x.jar.set(cookieName("customer", true), tok);
    return x;
  };

  // sliding idle window: use it every 6 days for a month and it stays valid until the absolute limit
  for (let i = 0; i < 4; i++) {
    advance(6 * 24 * 3600_000);
    assert.equal((await withToken(good).profile()).status, 200, `day ${(i + 1) * 6}`);
  }
  advance(5 * 24 * 3600_000 + 23 * 3600_000); // day 29 and 23 hours, last used 5d23h ago
  assert.equal((await withToken(good).profile()).status, 200);
  advance(2 * 3600_000); // past the 30-day absolute limit, however recently it was used
  assert.equal((await withToken(good).profile()).status, 401);

  // idle timeout: a fresh session unused for more than 7 days
  const c = await signedUp("cat@example.test");
  const tok = c.token()!;
  advance(SESSION_POLICY.customer.idleMs + 1000);
  assert.equal((await withToken(tok).profile()).status, 401);

  // tampered cookie: one character changed, truncated, or random of the right shape
  const d = await signedUp("dan@example.test");
  const dt = d.token()!;
  const flipped = dt.slice(0, 20) + (dt[20] === "A" ? "B" : "A") + dt.slice(21);
  for (const bad of [flipped, dt.slice(0, 42), dt + "x", "A".repeat(43), "../../etc/passwd", "' OR 1=1 --"]) assert.equal((await withToken(bad).profile()).status, 401, bad);
  assert.equal((await withToken(dt).profile()).status, 200);

  // revoked by the server, and by suspending the account
  await t.db.authSession.updateMany({ where: { tokenHash: hashToken(dt) }, data: { revokedAt: clock } });
  assert.equal((await withToken(dt).profile()).status, 401);
  const e = await signedUp("eve@example.test");
  const et = e.token()!;
  await t.db.customer.update({ where: { email: "eve@example.test" }, data: { status: "suspended" } });
  assert.equal((await withToken(et).profile()).status, 401);
});

test("a customer cookie is not an administrator session, and an administrator cookie is not a customer session", async () => {
  const c = await signedUp("ann@example.test");
  const asAdmin = new Browser();
  asAdmin.jar.set(cookieName("admin", true), c.token()!); // a customer token presented in the admin cookie
  assert.equal((await asAdmin.send(asAdmin.h.adminMe, "GET", "/api/admin/me")).status, 401);
  const { b: admin } = await adminBrowser();
  const asCustomer = new Browser();
  asCustomer.jar.set(cookieName("customer", true), admin.token("admin")!); // an admin token in the customer cookie
  assert.equal((await asCustomer.profile()).status, 401);
});

// ========================= email verification =========================

test("email verification: one-time, expiring, stored only as a hash, and the token is never in the response", async () => {
  const b = await signedUp("ann@example.test");
  const sent = mail.last("verification", "ann@example.test")!;
  assert.match(sent.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(sent.expiresAt.getTime() - clock.getTime(), VERIFICATION_TTL_MS);
  const stored = await t.db.emailVerificationToken.findMany();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].tokenHash, hashToken(sent.token));
  assert.equal(JSON.stringify(stored).includes(sent.token), false);
  assert.equal((await b.profile().then(json)).customer.emailVerified, false);

  const verify = (token: unknown) => new Browser().send(app().verifyEmail, "POST", "/api/auth/verify-email", { body: { token } });
  assert.equal((await verify(sent.token)).status, 200);
  assert.equal((await b.profile().then(json)).customer.emailVerified, true);
  assert.notEqual((await t.db.emailVerificationToken.findFirstOrThrow()).usedAt, null);
  // reuse
  const again = await verify(sent.token);
  assert.deepEqual([again.status, (await json(again)).error.code], [400, "invalid_token"]);
  // garbage of every kind gives the same answer as an unknown token
  for (const garbage of ["", "short", "A".repeat(43), "x".repeat(10_000), 12345, null, { $ne: 1 }, ["a"]]) {
    const r = await verify(garbage);
    assert.equal(r.status, 400, JSON.stringify(garbage));
  }
  assert.equal(logs.join("\n").includes(sent.token), false);
});

test("email verification: an expired token is refused, a resend invalidates the earlier link, concurrent use succeeds once", async () => {
  const b = await signedUp("ann@example.test");
  const first = mail.last("verification")!.token;
  advance(VERIFICATION_TTL_MS + 1000);
  const verify = (token: string) => new Browser().send(app().verifyEmail, "POST", "/api/auth/verify-email", { body: { token } });
  assert.equal((await verify(first)).status, 400);
  assert.equal((await b.profile().then(json)).customer.emailVerified, false);

  // sign in again (the 30-day session is still valid) and resend
  assert.equal((await b.send(b.h.resendVerification, "POST", "/api/auth/resend-verification", { body: {} })).status, 202);
  const second = mail.last("verification")!.token;
  assert.notEqual(first, second);
  assert.equal(await t.db.emailVerificationToken.count({ where: { usedAt: null } }), 1); // only the newest is live
  const results = await Promise.all([verify(second), verify(second), verify(second), verify(second)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400, 400, 400]);
  // resending to a verified customer sends nothing
  const before = mail.sent.length;
  assert.equal((await b.send(b.h.resendVerification, "POST", "/api/auth/resend-verification", { body: {} })).status, 202);
  assert.equal(mail.sent.length, before);
  // anonymous callers cannot trigger it
  assert.equal((await new Browser().send(app().resendVerification, "POST", "/api/auth/resend-verification", { body: {} })).status, 401);
});

// ========================= password reset =========================

test("forgot-password answers identically for known, unknown and suspended addresses, and emails only the real one", async () => {
  await signedUp("ann@example.test");
  mail.sent.length = 0;
  const ask = (email: string) => new Browser().send(app().forgotPassword, "POST", "/api/auth/forgot-password", { body: { email } });
  const known = await ask("ann@example.test");
  const unknown = await ask("nobody@example.test");
  await t.db.customer.update({ where: { email: "ann@example.test" }, data: { status: "suspended" } });
  const suspended = await ask("ann@example.test");
  for (const r of [known, unknown, suspended]) assert.equal(r.status, 202);
  const bodies = await Promise.all([known, unknown, suspended].map((r) => r.text()));
  assert.deepEqual(new Set(bodies).size, 1);
  assert.equal(bodies[0].includes("ann@"), false);
  assert.equal(mail.sent.filter((m) => m.kind === "password_reset").length, 1);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].to, "ann@example.test");
  assert.equal(await t.db.passwordResetToken.count(), 1);
  // a malformed address is a client error either way; it says nothing about accounts
  assert.equal((await ask("not an email")).status, 400);
});

test("password reset: valid token changes the password, ends every session, spends the token, and marks the mailbox verified", async () => {
  const phone = await signedUp("ann@example.test");
  const laptop = new Browser();
  assert.equal((await laptop.login()).status, 200);
  await new Browser().send(app().forgotPassword, "POST", "/api/auth/forgot-password", { body: { email: "ann@example.test" } });
  const reset = mail.last("password_reset", "ann@example.test")!;
  assert.equal(reset.expiresAt.getTime() - clock.getTime(), RESET_TTL_MS);
  const stored = await t.db.passwordResetToken.findFirstOrThrow();
  assert.equal(stored.tokenHash, hashToken(reset.token));
  assert.equal(JSON.stringify(stored).includes(reset.token), false);

  const doReset = (token: unknown, password: unknown) => new Browser().send(app().resetPassword, "POST", "/api/auth/reset-password", { body: { token, password } });
  // a weak password does NOT spend the token
  const weak = await doReset(reset.token, "short");
  assert.deepEqual([weak.status, (await json(weak)).error.code], [400, "invalid_request"]);
  assert.equal((await t.db.passwordResetToken.findFirstOrThrow()).usedAt, null);

  const NEW = "a brand new passphrase 42";
  const res = await doReset(reset.token, NEW);
  assert.equal(res.status, 200);
  assert.equal(JSON.stringify(await json(res)).includes(NEW), false);
  // every existing session is dead
  assert.equal((await phone.profile()).status, 401);
  assert.equal((await laptop.profile()).status, 401);
  assert.equal(await t.db.authSession.count({ where: { revokedAt: null } }), 0);
  // old password gone, new one works
  assert.equal((await new Browser().login("ann@example.test", PW)).status, 401);
  assert.equal((await new Browser().login("ann@example.test", NEW)).status, 200);
  assert.notEqual((await t.db.customer.findUniqueOrThrow({ where: { email: "ann@example.test" } })).emailVerifiedAt, null);
  // the token cannot be reused
  const reuse = await doReset(reset.token, "yet another passphrase 7");
  assert.deepEqual([reuse.status, (await json(reuse)).error.code], [400, "invalid_token"]);
  assert.equal((await new Browser().login("ann@example.test", "yet another passphrase 7")).status, 401);
});

test("password reset: expired, invalid, garbage and superseded tokens are all refused with the same answer", async () => {
  await signedUp("ann@example.test");
  const ask = () => new Browser().send(app().forgotPassword, "POST", "/api/auth/forgot-password", { body: { email: "ann@example.test" } });
  const doReset = (token: unknown) => new Browser().send(app().resetPassword, "POST", "/api/auth/reset-password", { body: { token, password: "a brand new passphrase 42" } });
  await ask();
  const first = mail.last("password_reset")!.token;
  await ask(); // a second request supersedes the first link
  const second = mail.last("password_reset")!.token;
  assert.notEqual(first, second);
  const answers: string[] = [];
  for (const bad of [first, "A".repeat(43), "short", "", "x".repeat(10_000)]) {
    const r = await doReset(bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    answers.push(JSON.stringify(await r.json()));
  }
  assert.equal(new Set(answers).size, 1); // superseded, unknown, malformed and oversized tokens: one identical answer
  for (const notAString of [42, null, { token: 1 }]) assert.equal((await doReset(notAString)).status, 400);
  advance(RESET_TTL_MS + 1000);
  assert.equal((await doReset(second)).status, 400);
  assert.equal((await new Browser().login("ann@example.test", PW)).status, 200); // password untouched by any failure
  // concurrent use of one live token: exactly one winner
  advance(0);
  await ask();
  const live = mail.last("password_reset")!.token;
  const results = await Promise.all([doReset(live), doReset(live), doReset(live)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400, 400]);
});

test("the reset endpoint can neither mass-assign fields nor sign anyone in", async () => {
  await signedUp("ann@example.test");
  const b = new Browser();
  const res = await b.send(b.h.resetPassword, "POST", "/api/auth/reset-password", { body: { token: "A".repeat(43), password: "a brand new passphrase 42", email: "x@y.zz", role: "admin" } });
  assert.equal(res.status, 400);
  assert.equal(b.jar.size, 0);
});

// ========================= change password / profile =========================

test("changing the password needs the current one, ends every other session, and gives this browser a fresh session", async () => {
  const phone = await signedUp("ann@example.test");
  const laptop = new Browser();
  await laptop.login();
  const oldToken = laptop.token()!;
  const change = (b: Browser, body: Record<string, unknown>) => b.send(b.h.passwordChange, "POST", "/api/customer/password", { body });
  assert.equal((await change(laptop, { currentPassword: "not my password!!", newPassword: "a brand new passphrase 42" })).status, 403);
  assert.equal((await change(laptop, { currentPassword: PW, newPassword: "short" })).status, 400);
  assert.equal((await change(laptop, { currentPassword: PW, newPassword: PW })).status, 400);
  assert.equal((await change(laptop, { currentPassword: PW, newPassword: "a brand new passphrase 42", role: "admin" })).status, 400);
  assert.equal((await laptop.profile()).status, 200); // failures changed nothing

  const res = await change(laptop, { currentPassword: PW, newPassword: "a brand new passphrase 42" });
  assert.equal(res.status, 200);
  assert.notEqual(laptop.token(), oldToken); // rotated
  assert.equal((await laptop.profile()).status, 200);
  assert.equal((await phone.profile()).status, 401); // other devices signed out
  const stale = new Browser();
  stale.jar.set(cookieName("customer", true), oldToken);
  assert.equal((await stale.profile()).status, 401);
  assert.equal((await new Browser().login("ann@example.test", PW)).status, 401);
  assert.equal((await new Browser().login("ann@example.test", "a brand new passphrase 42")).status, 200);
  assert.equal((await change(new Browser(), { currentPassword: PW, newPassword: "x".repeat(20) })).status, 401);
});

test("profile: a customer can change name, phone and country and nothing that is security-relevant", async () => {
  const b = await signedUp("ann@example.test");
  const patch = (body: unknown) => b.send(b.h.profilePatch, "PATCH", "/api/customer", { body });
  const ok = await patch({ name: "Ann B. Example", phone: "+44 20 7946 0000", countryCode: "GB" });
  assert.equal(ok.status, 200);
  assert.deepEqual((await json(ok)).customer, { ...(await json(await b.profile())).customer });
  const row = () => t.db.customer.findUniqueOrThrow({ where: { email: "ann@example.test" } });
  assert.deepEqual([(await row()).name, (await row()).phone, (await row()).countryCode], ["Ann B. Example", "+44 20 7946 0000", "GB"]);

  const snapshot = JSON.stringify(await row());
  const attempts: Record<string, unknown>[] = [
    { role: "ADMIN" }, { roles: ["admin"] }, { permissions: ["admins:manage"] }, { isAdmin: true }, { admin: true }, { isSuperAdmin: true },
    { status: "active" }, { accountStatus: "active" }, { emailVerified: true }, { emailVerifiedAt: "2020-01-01T00:00:00Z" }, { verified: true },
    { passwordHash: "scrypt$1$1$1$a$b" }, { password: "a brand new passphrase 42" }, { email: "other@example.test" }, { id: "x" }, { customerId: "x" },
    { createdAt: "2000-01-01" }, { name: "Mallory", role: "super_admin" }, { unknownField: 1 },
  ];
  for (const a of attempts) {
    const res = await patch(a);
    assert.equal(res.status, 400, JSON.stringify(a));
  }
  assert.equal(JSON.stringify(await row()), snapshot, "no rejected request changed the account");
  assert.equal(await t.db.adminUser.count(), 0);
  // the messages name server-managed fields rather than echoing a stack trace
  const named = await patch({ role: "ADMIN" });
  assert.match((await json(named)).error.details.join(), /"role" is managed by the server/);
  // bad values and empty bodies
  for (const bad of [{ name: "" }, { name: "<b>" }, { phone: "abc" }, { countryCode: "gb" }, { countryCode: "GBR" }, {}, [], "x"]) assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await patch({ phone: null, countryCode: null })).status, 200);
  // the response never carries internals
  const raw = JSON.stringify(await json(await b.profile()));
  for (const leak of ["passwordHash", "scrypt", "status", "role", "tokenHash"]) assert.equal(raw.includes(leak), false, leak);
});

// ========================= addresses & ownership =========================

const ADDR = { name: "Ann Example", line1: "1 Test Street", city: "Testville", postalCode: "T1 1TT", countryCode: "XX" };

test("addresses: create, update, set default, list and delete; the owner always comes from the session", async () => {
  const a = await signedUp("ann@example.test");
  const bob = await signedUp("bob@example.test");
  const annId = (await t.db.customer.findUniqueOrThrow({ where: { email: "ann@example.test" } })).id;
  const bobId = (await t.db.customer.findUniqueOrThrow({ where: { email: "bob@example.test" } })).id;

  const created = await a.send(a.h.addressesPost, "POST", "/api/customer/addresses", { body: { kind: "billing", isDefault: true, ...ADDR } });
  assert.equal(created.status, 201);
  const addr = (await json(created)).address;
  assert.equal((await t.db.address.findUniqueOrThrow({ where: { id: addr.id } })).customerId, annId);
  const second = (await json(await a.send(a.h.addressesPost, "POST", "/api/customer/addresses", { body: { kind: "billing", isDefault: true, ...ADDR, line1: "2 Other Road" } }))).address;
  const list = (await json(await a.send(a.h.addressesGet, "GET", "/api/customer/addresses"))).addresses;
  assert.deepEqual(list.map((x: { id: string; isDefault: boolean }) => [x.id, x.isDefault]), [[second.id, true], [addr.id, false]]); // a new default replaces the old
  assert.equal(JSON.stringify(list).includes("customerId"), false);

  const patched = await a.send(a.h.addressPatch, "PATCH", `/api/customer/addresses/${addr.id}`, { body: { city: "Newtown", isDefault: true }, params: { id: addr.id } });
  assert.equal(patched.status, 200);
  assert.deepEqual([(await json(patched)).address.city, (await t.db.address.findUniqueOrThrow({ where: { id: second.id } })).isDefault], ["Newtown", false]);
  assert.equal((await a.send(a.h.addressPatch, "PATCH", `/api/customer/addresses/${addr.id}`, { body: { countryCode: "xx" }, params: { id: addr.id } })).status, 400);

  // customer ID substitution: the body cannot choose the owner
  for (const body of [{ customerId: bobId }, { customer: { id: bobId } }, { userId: bobId }]) {
    const res = await a.send(a.h.addressesPost, "POST", "/api/customer/addresses", { body: { kind: "billing", ...ADDR, ...body } });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(await t.db.address.count({ where: { customerId: bobId } }), 0);
  assert.equal((await a.send(a.h.addressPatch, "PATCH", `/api/customer/addresses/${addr.id}`, { body: { customerId: bobId }, params: { id: addr.id } })).status, 400);
  assert.equal((await t.db.address.findUniqueOrThrow({ where: { id: addr.id } })).customerId, annId);

  // Bob cannot see, change or delete Ann's address, even knowing its id; the answer is the same as for a missing one
  const bobList = (await json(await bob.send(bob.h.addressesGet, "GET", "/api/customer/addresses"))).addresses;
  assert.deepEqual(bobList, []);
  const before = JSON.stringify(await t.db.address.findUniqueOrThrow({ where: { id: addr.id } }));
  const bobPatch = await bob.send(bob.h.addressPatch, "PATCH", `/api/customer/addresses/${addr.id}`, { body: { city: "Hacked" }, params: { id: addr.id } });
  const missingPatch = await bob.send(bob.h.addressPatch, "PATCH", "/api/customer/addresses/does-not-exist", { body: { city: "Hacked" }, params: { id: "does-not-exist" } });
  assert.deepEqual([bobPatch.status, await bobPatch.text()], [missingPatch.status, await missingPatch.text()]);
  assert.equal(bobPatch.status, 404);
  const bobDel = await bob.send(bob.h.addressDelete, "DELETE", `/api/customer/addresses/${addr.id}`, { params: { id: addr.id } });
  assert.equal(bobDel.status, 404);
  assert.equal(JSON.stringify(await t.db.address.findUniqueOrThrow({ where: { id: addr.id } })), before);

  assert.equal((await a.send(a.h.addressDelete, "DELETE", `/api/customer/addresses/${addr.id}`, { params: { id: addr.id } })).status, 200);
  assert.equal(await t.db.address.count({ where: { customerId: annId } }), 1);
  // anonymous callers
  const anon = new Browser();
  assert.equal((await anon.send(anon.h.addressesGet, "GET", "/api/customer/addresses")).status, 401);
  assert.equal((await anon.send(anon.h.addressesPost, "POST", "/api/customer/addresses", { body: { kind: "billing", ...ADDR } })).status, 401);
});

test("addresses: a customer can store at most 20", async () => {
  const a = await signedUp("ann@example.test");
  for (let i = 0; i < 20; i++) assert.equal((await a.send(a.h.addressesPost, "POST", "/api/customer/addresses", { body: { kind: "shipping", ...ADDR, line1: `${i} Road` } })).status, 201);
  const over = await a.send(a.h.addressesPost, "POST", "/api/customer/addresses", { body: { kind: "shipping", ...ADDR } });
  assert.deepEqual([over.status, (await json(over)).error.code], [422, "address_limit"]);
});

test("another customer's cart, orders and payments are unreachable with a real session, even by id (commerce on, isolated)", async () => {
  const env = ENABLED_ENV;
  const h = app(env);
  const a = await signedUp("ann@example.test", h);
  const b = await signedUp("bob@example.test", h);
  const v = await createVariant(t.db, { key: "own", priceCents: 10_000 });
  await t.db.customer.updateMany({ data: { emailVerifiedAt: new Date() } }); // ordering needs a verified address (B4)

  assert.equal((await a.send(h.cartCreate, "POST", "/api/cart", { body: {} })).status, 200);
  assert.equal((await a.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: 2 } })).status, 200);
  const order = (await json(await a.send(h.ordersPost, "POST", "/api/orders", { body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } }))).order;
  assert.ok(order.id);
  const annCart = await t.db.cart.findFirstOrThrow({ where: { customer: { email: "ann@example.test" } } });
  const pay = await t.db.payment.create({ data: { orderId: order.id, provider: "fake", idempotencyKey: "pay-key-ownership", amountCents: order.totalCents, currency: "EUR" } });

  // Ann reaches her own data
  assert.equal((await a.send(h.orderGet, "GET", `/api/orders/${order.id}`, { params: { id: order.id } })).status, 200);
  assert.equal((await a.send(h.paymentGet, "GET", `/api/payments/${pay.id}`, { params: { id: pay.id } })).status, 200);
  assert.equal((await json(await a.send(h.ordersGet, "GET", "/api/orders"))).orders.length, 1);

  // Bob, who knows the ids, gets exactly what a missing id gets
  const missing = await b.send(h.orderGet, "GET", "/api/orders/not-a-real-id", { params: { id: "not-a-real-id" } });
  const foreignOrder = await b.send(h.orderGet, "GET", `/api/orders/${order.id}`, { params: { id: order.id } });
  assert.deepEqual([foreignOrder.status, await foreignOrder.text()], [404, await missing.text()]);
  const foreignPay = await b.send(h.paymentGet, "GET", `/api/payments/${pay.id}`, { params: { id: pay.id } });
  assert.equal(foreignPay.status, 404);
  assert.deepEqual((await json(await b.send(h.ordersGet, "GET", "/api/orders"))).orders, []);
  const bobPays = await b.send(h.paymentsPost, "POST", "/api/payments", { body: { orderId: order.id }, headers: { "idempotency-key": "pay-key-0002" } });
  assert.ok([404, 503].includes(bobPays.status));
  assert.equal(await t.db.payment.count(), 1);

  // Bob's cart is Bob's: he cannot address Ann's cart by id, by body, or by an x-cart-token
  assert.equal((await b.send(h.cartGet, "GET", "/api/cart")).status, 404); // he has none yet
  const bobCart = (await json(await b.send(h.cartCreate, "POST", "/api/cart", { body: {} }))).cart;
  assert.notEqual(bobCart.id, annCart.id);
  assert.deepEqual(bobCart.lines, []);
  assert.equal((await b.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: 1, cartId: annCart.id } })).status, 400);
  assert.equal((await b.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: 1, customerId: annCart.customerId } })).status, 400);
  assert.equal((await t.db.cartItem.findMany({ where: { cartId: annCart.id } })).reduce((n, i) => n + i.quantity, 0), 2);
  const anon = new Browser(h);
  assert.equal((await anon.send(h.cartGet, "GET", "/api/cart")).status, 401);
  assert.equal((await anon.send(h.orderGet, "GET", `/api/orders/${order.id}`, { params: { id: order.id } })).status, 401);

  // the test-only header authenticator does not exist under real auth: it cannot impersonate anyone
  const spoof = await anon.send(h.orderGet, "GET", `/api/orders/${order.id}`, { params: { id: order.id }, headers: { "x-test-session": `customer:${annCart.customerId}` } });
  assert.equal(spoof.status, 401);
});

// ========================= anonymous cart -> account =========================

test("sign-in with an anonymous cart token adopts that cart; the token stops working; the response flags what needs attention", async () => {
  const h = app(ENABLED_ENV);
  const v = await createVariant(t.db, { key: "merge-a", priceCents: 10_000 });
  const anon = new Browser(h);
  const created = await json(await anon.send(h.cartCreate, "POST", "/api/cart", { body: {} }));
  const cartToken = created.token as string;
  assert.equal(typeof cartToken, "string");
  assert.equal((await anon.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: 3 }, headers: { "x-cart-token": cartToken } })).status, 200);

  const ann = await signedUp("ann@example.test", h);
  // the registration itself did not touch the anonymous cart
  assert.equal((await t.db.cart.findFirstOrThrow({ where: { sessionTokenHash: hashToken(cartToken) } })).customerId, null);

  const login = await ann.login("ann@example.test", PW, { "x-cart-token": cartToken });
  assert.equal(login.status, 200);
  const body = await json(login);
  assert.deepEqual([body.cart.outcome, body.cart.flagged], ["adopted", []]);
  const mine = await json(await ann.send(h.cartGet, "GET", "/api/cart"));
  assert.deepEqual(mine.cart.lines.map((l: { productId: string; quantity: number }) => [l.productId, l.quantity]), [[v.publicId, 3]]);
  // the old anonymous token no longer opens the cart
  assert.equal((await new Browser(h).send(h.cartGet, "GET", "/api/cart", { headers: { "x-cart-token": cartToken } })).status, 404);

  // a malformed token is ignored, not an error
  const other = await signedUp("cat@example.test", h);
  assert.equal((await other.login("cat@example.test", PW, { "x-cart-token": "bad token!" })).status, 200);
  assert.equal((await json(await other.login("cat@example.test", PW, { "x-cart-token": "A".repeat(30) }))).cart, undefined);
});

test("signing in merges the anonymous cart into an existing customer cart by the documented rules, and flags stale prices", async () => {
  const h = app(ENABLED_ENV);
  const va = await createVariant(t.db, { key: "m-a", priceCents: 10_000 });
  const vb = await createVariant(t.db, { key: "m-b", priceCents: 5_000 });
  const vc = await createVariant(t.db, { key: "m-c", priceCents: 2_000 });
  const ann = await signedUp("ann@example.test", h);
  await ann.send(h.cartCreate, "POST", "/api/cart", { body: {} });
  for (const [v, q] of [[va, 2], [vb, 1]] as const) await ann.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: q } });
  await ann.send(h.logout, "POST", "/api/auth/logout", { body: {} });

  const anon = new Browser(h);
  const cartToken = (await json(await anon.send(h.cartCreate, "POST", "/api/cart", { body: {} }))).token as string;
  for (const [v, q] of [[va, 5], [vc, 4]] as const) await anon.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: q }, headers: { "x-cart-token": cartToken } });
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=11000 WHERE "variantId"=$1`, [(await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: va.publicId } })).id]); // price moves after the snapshots

  const login = await ann.login("ann@example.test", PW, { "x-cart-token": cartToken });
  const body = await json(login);
  assert.equal(body.cart.outcome, "merged");
  const lines = (await json(await ann.send(h.cartGet, "GET", "/api/cart"))).cart.lines.map((l: { productId: string; quantity: number }) => [l.productId, l.quantity]).sort();
  assert.deepEqual(lines, [[va.publicId, 5], [vb.publicId, 1], [vc.publicId, 4]].sort()); // larger quantity wins (never 7); others kept
  assert.deepEqual(body.cart.flagged.map((f: { productId: string; status: string }) => [f.productId, f.status]), [[va.publicId, "price_changed"]]);
  assert.deepEqual(body.cart.notes.map((n: { note: string }) => n.note).sort(), ["quantity_combined"]);
  assert.equal(await t.db.cart.count({ where: { status: "open" } }), 1);
});

// ========================= administrators =========================

test("administrator authentication: anonymous 401, customer 403, admin 200; the roles and permissions are explicit", async () => {
  const anon = new Browser();
  const customer = await signedUp("ann@example.test");
  const { b: admin } = await adminBrowser("boss@example.test", "admin");
  const { b: root } = await adminBrowser("root@example.test", "super_admin");

  const adminApi = buildAdminApi(realAuthDeps(t.db, { env: OFF_ENV, now: () => clock, email: mail }));
  for (const [handler, path] of [[anon.h.adminMe, "/api/admin/me"], [adminApi.customers, "/api/admin/customers"]] as const) {
    assert.equal((await anon.send(handler, "GET", path)).status, 401, path);
    const asCustomer = await customer.send(handler, "GET", path);
    assert.equal(asCustomer.status, 403, path);
    assert.equal((await json(asCustomer)).error.code, "forbidden");
    assert.equal((await admin.send(handler, "GET", path)).status, 200, path);
  }
  const me = await json(await admin.send(admin.h.adminMe, "GET", "/api/admin/me"));
  assert.deepEqual([me.admin.email, me.admin.role, me.admin.permissions.includes("orders:manage"), me.admin.permissions.includes("admins:manage")], ["boss@example.test", "admin", true, false]);
  const rootMe = await json(await root.send(root.h.adminMe, "GET", "/api/admin/me"));
  assert.equal(rootMe.admin.permissions.includes("admins:manage"), true);
  assert.equal(JSON.stringify(me).includes("passwordHash"), false);
  assert.equal(JSON.stringify(await json(await admin.send(adminApi.customers, "GET", "/api/admin/customers"))).includes("passwordHash"), false);

  // an admin is not a customer: the customer APIs refuse the admin cookie
  assert.equal((await admin.send(admin.h.profileGet, "GET", "/api/customer")).status, 401);
  // unmatched /api/admin/* paths are closed to everyone who is not an admin, and 404 for those who are
  const [get] = admin.h.adminFallback;
  assert.equal((await anon.send(get, "GET", "/api/admin/anything/at/all")).status, 401);
  assert.equal((await customer.send(get, "GET", "/api/admin/anything/at/all")).status, 403);
  assert.equal((await admin.send(get, "GET", "/api/admin/anything/at/all", { params: { path: "anything/at/all" } })).status, 404);

  // the admin cookie is stricter than the customer one
  const adminCookie = (await new Browser().send(anon.h.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "boss@example.test", password: "an admin passphrase here" } })).headers.getSetCookie()[0];
  assert.match(adminCookie, /^__Host-lh_admin=[A-Za-z0-9_-]{43}; Max-Age=28800; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
});

test("a role without the permission is denied on a real route; the role that has it is allowed", async () => {
  const guarded = route({ method: "GET", auth: "admin", permission: "admins:manage", commerce: "open", run: async () => jsonOk({ ok: true }) }, realAuthDeps(t.db, { now: () => clock, email: mail }));
  const { b: admin } = await adminBrowser("boss@example.test", "admin");
  const { b: root } = await adminBrowser("root@example.test", "super_admin");
  const customer = await signedUp("ann@example.test");
  assert.equal((await new Browser().send(guarded, "GET", "/x")).status, 401);
  assert.equal((await customer.send(guarded, "GET", "/x")).status, 403);
  assert.equal((await admin.send(guarded, "GET", "/x")).status, 403);
  assert.equal((await root.send(guarded, "GET", "/x")).status, 200);
});

test("administrator sign-in is its own door: customer credentials do not work there, nor admin credentials on the customer door", async () => {
  await signedUp("ann@example.test");
  const a = await makeAdmin("boss@example.test");
  const door = (email: string, password: string) => {
    const b = new Browser();
    return b.send(b.h.adminLogin, "POST", "/api/admin/auth/login", { body: { email, password } });
  };
  assert.equal((await door("ann@example.test", PW)).status, 401); // a customer
  assert.equal((await door(a.email, "wrong passphrase here!!")).status, 401);
  assert.equal((await door("nobody@example.test", PW)).status, 401);
  assert.equal((await new Browser().login(a.email, a.password)).status, 401); // an admin on the customer door
  // identical failure bodies
  const x = await (await door(a.email, "wrong passphrase here!!")).text();
  const y = await (await door("nobody@example.test", PW)).text();
  assert.equal(x, y);
  // the same email may exist as both a customer and an administrator, and never mixes
  const both = await signedUp("boss@example.test");
  assert.equal((await both.profile()).status, 200);
  assert.equal((await both.send(both.h.adminMe, "GET", "/api/admin/me")).status, 403);
  assert.equal((await door("boss@example.test", a.password)).status, 200);
});

test("administrator sessions are short, end on role change and on disable, and rotate at sign-in", async () => {
  const { b, id } = await adminBrowser();
  const tokenAt = (x: Browser) => x.token("admin")!;
  const me = () => b.send(b.h.adminMe, "GET", "/api/admin/me");
  assert.equal((await me()).status, 200);
  advance(29 * 60_000);
  assert.equal((await me()).status, 200); // used within the 30-minute idle window
  advance(SESSION_POLICY.admin.idleMs + 1000);
  assert.equal((await me()).status, 401); // idle too long

  // however busy, it ends at the 8-hour absolute limit
  const { b: b2 } = await adminBrowser("two@example.test");
  for (let i = 0; i < 23; i++) {
    advance(20 * 60_000);
    assert.equal((await b2.send(b2.h.adminMe, "GET", "/api/admin/me")).status, 200, `after ${(i + 1) * 20} minutes`);
  }
  advance(20 * 60_000);
  assert.equal((await b2.send(b2.h.adminMe, "GET", "/api/admin/me")).status, 401);

  // re-signing in rotates
  const c = new Browser();
  const login = () => c.send(c.h.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "boss@example.test", password: "an admin passphrase here" } });
  await login();
  const t1 = tokenAt(c);
  await login();
  assert.notEqual(tokenAt(c), t1);
  const replay = new Browser();
  replay.jar.set(cookieName("admin", true), t1);
  assert.equal((await replay.send(replay.h.adminMe, "GET", "/api/admin/me")).status, 401);

  // a privilege change ends existing sessions: they must sign in again under the new role
  assert.equal((await c.send(c.h.adminMe, "GET", "/api/admin/me")).status, 200);
  await setRole({ db: t.db, now: clock }, id, "super_admin");
  assert.equal((await c.send(c.h.adminMe, "GET", "/api/admin/me")).status, 401);
  await login();
  assert.equal((await json(await c.send(c.h.adminMe, "GET", "/api/admin/me"))).admin.role, "super_admin");
  // disabling an administrator ends sessions and blocks sign-in
  await setStatus({ db: t.db, now: clock }, id, "disabled");
  assert.equal((await c.send(c.h.adminMe, "GET", "/api/admin/me")).status, 401);
  assert.equal((await login()).status, 401);
});

test("there is no public way to become an administrator", async () => {
  // no route file mentions an admin registration endpoint
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
  const api = join(process.cwd(), "src", "app", "api");
  assert.equal(files(api).some((f) => /register-admin|admin[\\/]register|admin[\\/]signup|admin[\\/]auth[\\/]register/i.test(f)), false);
  assert.equal(existsSync(join(api, "register-admin")), false);
  // the paths a client might guess land in the guarded fallback
  const anon = new Browser();
  const [, post] = anon.h.adminFallback;
  assert.equal((await anon.send(post, "POST", "/api/admin/auth/register", { body: { email: "x@y.zz", password: PW, role: "admin" } })).status, 401);
  const customer = await signedUp("ann@example.test");
  assert.equal((await customer.send(post, "POST", "/api/admin/register", { body: { email: "x@y.zz", password: PW, role: "super_admin" } })).status, 403);
  // customer registration refuses any attempt to pick a role, and creates only a customer
  const b = new Browser();
  assert.equal((await b.send(b.h.register, "POST", "/api/auth/register", { body: { email: "m@example.test", name: "M", password: PW, role: "super_admin" } })).status, 400);
  assert.equal(await t.db.adminUser.count(), 0);
  // a customer cannot create customers or fulfil orders through the legacy admin endpoints either
  assert.equal((await customer.send(customer.h.customersPost, "POST", "/api/customers", { body: { email: "z@y.zz" } })).status, 403);
  assert.equal((await customer.send(customer.h.fulfilmentPost, "POST", "/api/fulfilment", { body: { orderId: "o1" } })).status, 403);
});

test("createAdminAccount validates everything, never stores a plaintext password, and refuses duplicates", async () => {
  const ctxA = { db: t.db, now: clock };
  const base = { email: "Boss@Example.test", name: "The Boss", password: "an admin passphrase here", role: "admin" };
  const out = await createAdminAccount(ctxA, base);
  assert.equal(out.ok, true);
  const row = await t.db.adminUser.findFirstOrThrow();
  assert.deepEqual([row.email, row.role, row.status], ["boss@example.test", "admin", "active"]);
  assert.match(row.passwordHash, /^scrypt\$/);
  assert.equal(row.passwordHash.includes("passphrase"), false);
  assert.equal(JSON.stringify(out).includes(base.password), false);
  for (const bad of [{ ...base, email: "x" }, { ...base, password: "short" }, { ...base, role: "root" }, { ...base, role: "customer" }, { ...base, name: "" }, { ...base, role: undefined }]) {
    assert.equal((await createAdminAccount(ctxA, { ...bad, email: bad.email === "x" ? "x" : "other@example.test" })).ok, false, JSON.stringify(bad));
  }
  const dup = await createAdminAccount(ctxA, base);
  assert.equal(dup.ok, false);
  assert.equal(await t.db.adminUser.count(), 1);
  await assert.rejects(t.sql(`INSERT INTO "AdminUser"(id,email,name,"passwordHash",role,"updatedAt") VALUES ('x','UPPER@Case.test','n','h','admin', now())`), /AdminUser_email_lowercase/);
});

// ========================= CSRF =========================

test("every state-changing account endpoint refuses a cross-origin or origin-less request and changes nothing", async () => {
  const ann = await signedUp("ann@example.test");
  const { b: admin } = await adminBrowser();
  const evil = "https://evil.example.test";
  type Case = [Browser, (r: Request, c?: { params: Promise<Record<string, string>> }) => Promise<Response>, string, string, unknown, Record<string, string>?];
  const cases: Case[] = [
    [ann, ann.h.login, "POST", "/api/auth/login", { email: "ann@example.test", password: PW }],
    [ann, ann.h.logout, "POST", "/api/auth/logout", {}],
    [ann, ann.h.register, "POST", "/api/auth/register", { email: "new@example.test", name: "N", password: PW }],
    [ann, ann.h.forgotPassword, "POST", "/api/auth/forgot-password", { email: "ann@example.test" }],
    [ann, ann.h.resetPassword, "POST", "/api/auth/reset-password", { token: "A".repeat(43), password: "a brand new passphrase 42" }],
    [ann, ann.h.verifyEmail, "POST", "/api/auth/verify-email", { token: "A".repeat(43) }],
    [ann, ann.h.resendVerification, "POST", "/api/auth/resend-verification", {}],
    [ann, ann.h.profilePatch, "PATCH", "/api/customer", { name: "Hacked" }],
    [ann, ann.h.passwordChange, "POST", "/api/customer/password", { currentPassword: PW, newPassword: "a brand new passphrase 42" }],
    [ann, ann.h.addressesPost, "POST", "/api/customer/addresses", { kind: "billing", ...ADDR }],
    [ann, ann.h.addressPatch, "PATCH", "/api/customer/addresses/x", { city: "Z" }, { id: "x" }],
    [ann, ann.h.addressDelete, "DELETE", "/api/customer/addresses/x", undefined, { id: "x" }],
    [admin, admin.h.adminLogin, "POST", "/api/admin/auth/login", { email: "boss@example.test", password: "an admin passphrase here" }],
    [admin, admin.h.adminLogout, "POST", "/api/admin/auth/logout", {}],
    [admin, admin.h.adminFallback[1], "POST", "/api/admin/anything", {}],
    [admin, admin.h.customersPost, "POST", "/api/customers", { email: "q@y.zz" }],
  ];
  const snapshot = async () => JSON.stringify([await t.db.customer.findMany({ orderBy: { id: "asc" } }), await sessionRows(), await t.db.address.count(), await t.db.passwordResetToken.count()]);
  const before = await snapshot();
  for (const [browser, handler, method, path, body, params] of cases) {
    for (const origin of [evil, null, "null", SITE + ".evil.test", "http://shop.example.test"] as const) {
      const res = await browser.send(handler, method, path, { body, origin, params });
      assert.equal(res.status, 403, `${method} ${path} origin=${origin}`);
      assert.equal((await json(res)).error.code, "origin_not_allowed");
      assert.equal(res.headers.getSetCookie().length, 0);
    }
    // same-origin but not JSON (a plain HTML form post)
    if (body !== undefined) {
      const res = await handler(browser.req(method, path, { body: undefined, headers: { "content-type": "application/x-www-form-urlencoded" } }), params ? ctx(params) : undefined);
      assert.ok([400, 401, 403, 404].includes(res.status), `${path} ${res.status}`);
    }
  }
  assert.equal(await snapshot(), before);
  // GET requests have no side effects: the session endpoint changes nothing
  assert.equal((await ann.me()).status, 200);
  assert.equal(await snapshot(), before);
});

test("form posts cannot sign anyone in or out: JSON content type is required on every mutation", async () => {
  const ann = await signedUp("ann@example.test");
  const res = await ann.h.logout(new Request(`${SITE}/api/auth/logout`, { method: "POST", headers: { origin: SITE, "content-type": "application/x-www-form-urlencoded", cookie: ann.cookieHeader }, body: "a=b" }));
  assert.equal(res.status, 400);
  assert.equal((await ann.profile()).status, 200); // still signed in
});

// ========================= leakage =========================

test("no response or log line contains a password, hash, session token, reset token or verification token", async () => {
  const secrets: string[] = [];
  const bodies: string[] = [];
  const watch = async (res: Response) => {
    const text = await res.clone().text();
    bodies.push(text, ...res.headers.getSetCookie().map((c) => c.replace(/^[^=]+=[^;]*/, "")));
    return res;
  };
  const b = new Browser();
  await watch(await b.register("ann@example.test", "Ann", PW));
  secrets.push(b.token()!, mail.last("verification")!.token);
  await watch(await b.profile());
  await watch(await b.me());
  await watch(await b.send(b.h.profilePatch, "PATCH", "/api/customer", { body: { role: "admin" } }));
  await watch(await b.send(b.h.verifyEmail, "POST", "/api/auth/verify-email", { body: { token: mail.last("verification")!.token } }));
  await watch(await b.send(b.h.passwordChange, "POST", "/api/customer/password", { body: { currentPassword: "wrong password value", newPassword: "another good passphrase 9" } }));
  await watch(await b.send(b.h.logout, "POST", "/api/auth/logout", { body: {} }));
  await watch(await b.login("ann@example.test", "bad guess of a password"));
  await watch(await new Browser().send(b.h.forgotPassword, "POST", "/api/auth/forgot-password", { body: { email: "ann@example.test" } }));
  secrets.push(mail.last("password_reset")!.token);
  await watch(await new Browser().send(b.h.resetPassword, "POST", "/api/auth/reset-password", { body: { token: mail.last("password_reset")!.token, password: "a brand new passphrase 42" } }));
  const row = await t.db.customer.findFirstOrThrow();
  const all = [...bodies, ...logs].join("\n");
  for (const s of [...secrets, PW, "bad guess of a password", "wrong password value", "another good passphrase 9", "a brand new passphrase 42", row.passwordHash!, hashToken(secrets[0])]) assert.equal(all.includes(s), false, s.slice(0, 12));
  for (const word of ["scrypt$", "passwordHash", "tokenHash", "stack"]) assert.equal(all.includes(word), false, word);
});

test("errors on auth endpoints never expose SQL, Prisma or stack traces", async () => {
  const broken = buildAuthHandlers({ ...realAuthDeps(t.db, { env: OFF_ENV, now: () => clock, email: mail }), db: async () => { throw new Error('connect ECONNREFUSED postgresql://user:hunter2@db:5432/prod SELECT * FROM "Customer"'); } });
  const res = await broken.login(new Request(`${SITE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ email: "a@b.cd", password: PW }) }));
  assert.equal(res.status, 500);
  const text = await res.text();
  for (const leak of ["hunter2", "postgresql", "SELECT", "ECONNREFUSED", "Customer"]) assert.equal(text.includes(leak), false, leak);
  assert.equal(logs.join("\n").includes("hunter2"), false);
});

// ========================= development outbox =========================

test("the development outbox answers 404 unless NODE_ENV is development", async () => {
  const get = async (env: Record<string, string | undefined>) => {
    const h = buildAuthHandlers(realAuthDeps(t.db, { env: { ...OFF_ENV, ...env }, now: () => clock, email: mail }));
    return h.devOutbox(new Request(`${SITE}/api/dev/outbox`));
  };
  assert.equal((await get({})).status, 404);
  assert.equal((await get({ NODE_ENV: "production" })).status, 404);
  assert.equal((await get({ NODE_ENV: "development" })).status, 200);
});

// ========================= seed and migrations =========================

test("seeding the reference catalogue twice creates no customers, administrators, passwords or sessions", async () => {
  const data = loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"));
  assert.ok(data, "approved catalogue present");
  const plan = planCatalogueSync(data);
  await seedReferenceCatalogue(t.db, plan);
  const afterFirst = await t.db.productVariant.count();
  await seedReferenceCatalogue(t.db, plan);
  assert.equal(await t.db.productVariant.count(), afterFirst);
  assert.equal(afterFirst, 54);
  assert.deepEqual(
    [await t.db.customer.count(), await t.db.adminUser.count(), await t.db.authSession.count(), await t.db.emailVerificationToken.count(), await t.db.passwordResetToken.count(), await t.db.order.count(), await t.db.payment.count(), await t.db.licenceInventory.count(), await t.db.cart.count()],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
  assert.equal(await t.db.variantPrice.count({ where: { sellingPriceCents: { not: null } } }), 0);
});

test("a session row must belong to exactly one identity, and expire after it was created", async () => {
  const c = await t.db.customer.create({ data: { email: "own@example.test" } });
  const a = await t.db.adminUser.create({ data: { email: "own-admin@example.test", name: "A", passwordHash: "h", role: "admin" } });
  const ins = (customerId: string | null, adminId: string | null, exp = "now() + interval '1 day'") =>
    t.sql(`INSERT INTO "AuthSession"(id,"tokenHash","customerId","adminId","expiresAt") VALUES (gen_random_uuid()::text, gen_random_uuid()::text, $1, $2, ${exp})`, [customerId, adminId]);
  await ins(c.id, null);
  await ins(null, a.id);
  await assert.rejects(ins(c.id, a.id), /AuthSession_exactly_one_owner/);
  await assert.rejects(ins(null, null), /AuthSession_exactly_one_owner/);
  await assert.rejects(ins(c.id, null, "now() - interval '1 day'"), /AuthSession_expiry_after_creation/);
  // deleting an account removes its sessions and tokens
  await t.db.emailVerificationToken.create({ data: { customerId: c.id, tokenHash: "h1", expiresAt: new Date(NOW.getTime() + 1000) } });
  await t.db.customer.delete({ where: { id: c.id } });
  assert.equal(await t.db.authSession.count({ where: { customerId: c.id } }), 0);
  assert.equal(await t.db.emailVerificationToken.count(), 0);
});

test("registering with an anonymous cart token keeps the basket: the cart moves to the new account", async () => {
  const h = app(ENABLED_ENV);
  const v = await createVariant(t.db, { key: "reg-merge", priceCents: 10_000 });
  const anon = new Browser(h);
  const cartToken = (await json(await anon.send(h.cartCreate, "POST", "/api/cart", { body: {} }))).token as string;
  await anon.send(h.cartItemsPost, "POST", "/api/cart/items", { body: { variantId: v.publicId, quantity: 2 }, headers: { "x-cart-token": cartToken } });

  const ann = new Browser(h);
  const res = await ann.send(h.register, "POST", "/api/auth/register", { body: { email: "ann@example.test", name: "Ann Example", password: PW }, headers: { "x-cart-token": cartToken } });
  assert.equal(res.status, 201);
  assert.equal((await json(res)).cart.outcome, "adopted");
  const mine = await json(await ann.send(h.cartGet, "GET", "/api/cart"));
  assert.deepEqual(mine.cart.lines.map((l: { productId: string; quantity: number }) => [l.productId, l.quantity]), [[v.publicId, 2]]);

  // a registration with no token, or a malformed one, is unchanged
  const bob = new Browser(h);
  const plain = await bob.send(h.register, "POST", "/api/auth/register", { body: { email: "bob@example.test", name: "Bob Example", password: PW }, headers: { "x-cart-token": "bad token!" } });
  assert.equal(plain.status, 201);
  assert.equal((await json(plain)).cart, undefined);
});

test("GET /api/commerce/status says only whether ordering is open: closed when the tax rules are missing, with no reasons given", async () => {
  const status = async (env: Record<string, string | undefined>) => {
    const h = app(env);
    const res = await h.commerceStatus(new Request(`${SITE}/api/commerce/status`));
    assert.equal(res.status, 200);
    return json(res);
  };
  assert.deepEqual(await status(ENABLED_ENV), { open: true, countries: ["XX"], paymentMethods: [{ key: "fake", label: "Test payment (development)" }] });
  assert.deepEqual(await status({ ...ENABLED_ENV, TAX_RULES_JSON: undefined }), { open: false, countries: [] }, "commerce requested but tax rules missing: not open");
  assert.deepEqual(await status({}), { open: false, countries: [] });
});
