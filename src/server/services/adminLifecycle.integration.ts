// The administrator lifecycle, driven through the REAL route handlers against a real PostgreSQL: password change and reset, two-step
// verification (enrolment, sign-in challenge, recovery codes, reset), invitations and session management. Requests are authenticated
// only by cookies issued by the sign-in endpoints, exactly as in production. Data is synthetic and lives in the throw-away database.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createAdminAccount } from "../auth/admin";
import { MemoryEmailSender, unconfiguredSender, type EmailSender } from "../auth/email";
import { registerAccount } from "../auth/customer";
import { currentTotp } from "../auth/mfa";
import { setLogSink } from "../logger";
import { buildAdminAccountHandlers } from "./adminAccountHandlers";
import { buildAuthHandlers } from "./authHandlers";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ENABLED_ENV, NOW, realAuthDeps, SITE } from "../testing/fixtures";

type Env = Record<string, string | undefined>;
const OFF_ENV: Env = { ...ENABLED_ENV, COMMERCE_ENABLED: "false" };
const REQUIRED_ENV: Env = { ...OFF_ENV, ADMIN_MFA_REQUIRED: "true" };
const PASSWORD = "an admin passphrase here";
const NEW_PASSWORD = "a brand new passphrase 42";

let t: TestDatabase;
let clock = NOW;
let mail = new MemoryEmailSender();
const logs: string[] = [];
const advance = (ms: number) => (clock = new Date(clock.getTime() + ms));
const nextStep = () => advance(31_000);

before(async () => {
  t = await startTestDatabase();
  setLogSink((l) => logs.push(l));
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  clock = NOW;
  mail = new MemoryEmailSender();
  logs.length = 0;
});

function stack(env: Env = OFF_ENV, email: EmailSender = mail) {
  const deps = realAuthDeps(t.db, { env, now: () => clock, email });
  return { auth: buildAuthHandlers(deps), acct: buildAdminAccountHandlers(deps), admin: buildAdminApi(deps) };
}
type Stack = ReturnType<typeof stack>;
type Handler = (r: Request, c?: { params: Promise<Record<string, string>> }) => Promise<Response>;
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let ipCounter = 0;
/** A browser: a cookie jar over the real handlers. Each request comes from its own address unless told otherwise. */
class Client {
  jar = new Map<string, string>();
  async send(handler: Handler, method: string, path: string, o: { body?: unknown; params?: Record<string, string>; origin?: string | null; headers?: Record<string, string>; ip?: string } = {}) {
    const headers: Record<string, string> = {
      ...(o.origin === null || method === "GET" ? {} : { origin: o.origin ?? SITE }),
      ...(o.body !== undefined && method !== "GET" ? { "content-type": "application/json" } : {}),
      ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
      "x-forwarded-for": o.ip ?? `10.0.0.${++ipCounter % 250}`,
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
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
  get cookie() {
    return [...this.jar.values()][0];
  }
}

async function makeAdmin(email: string, role: "admin" | "super_admin", password = PASSWORD) {
  const out = await createAdminAccount({ db: t.db, now: NOW }, { email, name: `Test ${role}`, password, role });
  assert.equal(out.ok, true, JSON.stringify(out));
  return (out as { admin: { id: string } }).admin.id;
}
async function signIn(s: Stack, email: string, role: "admin" | "super_admin" = "admin", password = PASSWORD) {
  const id = await makeAdmin(email, role, password);
  const c = new Client();
  const res = await c.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email, password } });
  assert.equal(res.status, 200);
  assert.equal(c.jar.size, 1, "a session cookie was issued");
  return { c, id };
}
const audit = (action: string) => t.db.adminAuditLog.findMany({ where: { action }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const liveSessions = (adminId: string) => t.db.authSession.count({ where: { adminId, revokedAt: null } });

/** Enrols an authenticator for the signed-in client. Returns the base32 secret and the recovery codes. */
async function enrol(s: Stack, c: Client) {
  const setup = await c.send(s.acct.mfaSetup, "POST", "/api/admin/me/mfa/setup", { body: {} });
  assert.equal(setup.status, 200);
  const secret = (await json(setup)).data.secret as string;
  const en = await c.send(s.acct.mfaEnable, "POST", "/api/admin/me/mfa/enable", { body: { code: currentTotp(secret, clock) } });
  assert.equal(en.status, 200, JSON.stringify(await en.clone().json()));
  return { secret, codes: (await json(en)).data.recoveryCodes as string[] };
}

/** Password step, then the code step. Returns the second-step response and the client. */
async function signInWithCode(s: Stack, email: string, factor: { code?: string; recoveryCode?: string }, password = PASSWORD) {
  const c = new Client();
  const first = await c.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email, password } });
  const body = await json(first);
  assert.equal(first.status, 200);
  assert.equal(body.mfaRequired, true);
  assert.equal(c.jar.size, 0, "the password alone creates NO session");
  const second = await c.send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: body.challenge, ...factor } });
  return { c, second, challenge: body.challenge as string };
}

// =============================== password change ===============================

test("password change: success rotates the session, ends all others, accepts the new password and audits it", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const other = new Client();
  await other.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } });
  assert.equal(await liveSessions(id), 2);
  const before = c.cookie;

  const res = await c.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD } });
  assert.equal(res.status, 200);
  assert.notEqual(c.cookie, before, "a brand-new session token (no session fixation)");
  assert.equal(await liveSessions(id), 1, "every other session ended, only the fresh one lives");
  assert.equal((await other.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 401);
  assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200);

  const fresh = new Client();
  assert.equal((await fresh.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } })).status, 401, "the old password is dead");
  assert.equal((await fresh.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: NEW_PASSWORD } })).status, 200);

  const rows = await audit("admin.password.change");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].adminId, id);
  assert.equal(JSON.stringify(rows[0].metadata).includes(NEW_PASSWORD), false);
  assert.equal(logs.join("\n").includes(NEW_PASSWORD), false);
  const stored = await t.db.adminUser.findUniqueOrThrow({ where: { id } });
  assert.match(stored.passwordHash, /^scrypt\$/);
  assert.ok(stored.passwordChangedAt);
});

test("password change: a wrong current password, a weak or unchanged new one and a mismatched confirmation change nothing", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "staff@example.test");
  const hash = (await t.db.adminUser.findUniqueOrThrow({ where: { id } })).passwordHash;
  const attempt = async (body: Record<string, unknown>) => c.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { body });

  const wrong = await attempt({ currentPassword: "not the password at all", newPassword: NEW_PASSWORD });
  assert.equal(wrong.status, 403);
  assert.equal((await json(wrong)).error.code, "wrong_password");
  assert.equal((await attempt({ currentPassword: PASSWORD, newPassword: "short" })).status, 400);
  assert.equal((await attempt({ currentPassword: PASSWORD, newPassword: "aaaaaaaaaaaaaaaa" })).status, 400, "repetitive");
  assert.equal((await attempt({ currentPassword: PASSWORD, newPassword: PASSWORD })).status, 400, "must differ");
  assert.equal((await attempt({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: "something else entirely" })).status, 400);
  assert.equal((await attempt({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, role: "super_admin" })).status, 400, "no extra fields");
  assert.equal((await attempt({ newPassword: NEW_PASSWORD })).status, 400);

  assert.equal((await t.db.adminUser.findUniqueOrThrow({ where: { id } })).passwordHash, hash, "the stored hash never changed");
  assert.equal((await audit("admin.password.change")).length, 0);
  assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200, "and the session survived");
});

test("password change: needs an administrator session, the site origin, and is rate limited per session", async () => {
  const s = stack();
  const anon = new Client();
  assert.equal((await anon.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } })).status, 401);

  await registerAccount({ db: t.db, now: NOW, email: mail }, { email: "shopper@example.test", name: "Shopper", password: "a customer passphrase here" });
  const shopper = new Client();
  await shopper.send(s.auth.login, "POST", "/api/auth/login", { body: { email: "shopper@example.test", password: "a customer passphrase here" } });
  assert.equal((await shopper.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { body: { currentPassword: "a customer passphrase here", newPassword: NEW_PASSWORD } })).status, 403);

  const { c } = await signIn(s, "staff@example.test");
  assert.equal((await c.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { origin: null, body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } })).status, 403, "no Origin");
  assert.equal((await c.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { origin: "https://evil.example", body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } })).status, 403, "foreign Origin");

  let limited = 0;
  for (let i = 0; i < 16; i++) if ((await c.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { body: { currentPassword: "wrong wrong wrong wrong", newPassword: NEW_PASSWORD } })).status === 429) limited++;
  assert.ok(limited >= 1, "guessing the current password is throttled");
});

// =============================== password reset ===============================

test("password reset: the answer is identical for a real and an unknown address, and only a real one gets a message", async () => {
  const s = stack();
  await makeAdmin("real@example.test", "admin");
  const a = await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "real@example.test" } });
  const b = await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "nobody@example.test" } });
  assert.equal(a.status, 202);
  assert.equal(b.status, 202);
  assert.deepEqual(await json(a), await json(b));
  assert.equal(mail.sent.length, 1);
  assert.deepEqual([mail.sent[0].kind, mail.sent[0].to], ["admin_password_reset", "real@example.test"]);

  // a disabled account and a CUSTOMER with the same address get nothing
  const id = await makeAdmin("off@example.test", "admin");
  await t.db.adminUser.update({ where: { id }, data: { status: "disabled" } });
  await registerAccount({ db: t.db, now: NOW, email: new MemoryEmailSender() }, { email: "shopper@example.test", name: "Shopper", password: "a customer passphrase here" });
  for (const email of ["off@example.test", "shopper@example.test"]) assert.equal((await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email } })).status, 202);
  assert.equal(mail.sent.length, 1);
  assert.equal(await t.db.adminPasswordResetToken.count(), 1, "one token, for the one real account");
});

test("password reset: the token is single-use, stored only as a hash, and ends every session", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "root@example.test" } });
  const token = mail.last("admin_password_reset")!.token;
  const row = await t.db.adminPasswordResetToken.findFirstOrThrow({ where: { adminId: id } });
  assert.notEqual(row.tokenHash, token);
  assert.match(row.tokenHash, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(logs).includes(token), false, "the token is never logged");

  const done = await new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token, password: NEW_PASSWORD } });
  assert.equal(done.status, 200);
  assert.equal(await liveSessions(id), 0, "every session ended");
  assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 401);
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: NEW_PASSWORD } })).status, 200);
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } })).status, 401);

  const again = await new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token, password: "yet another passphrase 7" } });
  assert.equal(again.status, 400, "a spent token is dead");
  assert.equal((await json(again)).error.code, "invalid_token");
  const audits = await audit("admin.password.reset");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].adminId, id);
});

test("password reset: an expired, unknown, malformed or superseded token is refused, with one message for all", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  const request = () => new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "root@example.test" } });
  const reset = (token: string) => new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token, password: NEW_PASSWORD } });

  await request();
  const first = mail.last("admin_password_reset")!.token;
  await request();
  const second = mail.last("admin_password_reset")!.token;
  assert.notEqual(first, second);
  const superseded = await reset(first);
  assert.equal(superseded.status, 400, "asking again kills the earlier link");

  advance(31 * 60_000); // the 30 minute lifetime has passed
  const expired = await reset(second);
  const unknown = await reset("A".repeat(43));
  const malformed = await reset("nope");
  for (const r of [superseded, expired, unknown, malformed]) {
    assert.equal(r.status, 400);
    assert.deepEqual((await json(r)).error, { code: "invalid_token", message: "This link is invalid or has expired." });
  }
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } })).status, 200, "the password never changed");
});

test("password reset: a weak new password does not burn the link; the same link then works", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "root@example.test" } });
  const token = mail.last("admin_password_reset")!.token;
  const weak = await new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token, password: "short" } });
  assert.equal(weak.status, 400);
  assert.equal((await json(weak)).error.code, "invalid_request");
  assert.equal((await new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token, password: NEW_PASSWORD } })).status, 200);
});

test("password reset: a disabled administrator's link does not work, and a reset never switches two-step verification off", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "root@example.test" } });
  const token = mail.last("admin_password_reset")!.token;
  assert.equal((await new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token, password: NEW_PASSWORD } })).status, 200);

  const state = await t.db.adminUser.findUniqueOrThrow({ where: { id } });
  assert.ok(state.mfaEnabledAt, "two-step verification is still on");
  nextStep();
  const { second } = await signInWithCode(s, "root@example.test", { code: currentTotp(secret, clock) }, NEW_PASSWORD);
  assert.equal(second.status, 200);

  // a link issued before the account was disabled is dead afterwards
  await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "root@example.test" } });
  const late = mail.last("admin_password_reset")!.token;
  await t.db.adminUser.update({ where: { id }, data: { status: "disabled" } });
  assert.equal((await new Client().send(s.acct.adminResetPassword, "POST", "/api/admin/auth/reset-password", { body: { token: late, password: "another good passphrase 9" } })).status, 400);
});

test("password reset: requests are rate limited per address and per email, so nobody can be mail-bombed", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  const statuses: number[] = [];
  for (let i = 0; i < 8; i++) statuses.push((await new Client().send(s.acct.adminForgotPassword, "POST", "/api/admin/auth/forgot-password", { body: { email: "root@example.test" } })).status); // a different address each time
  assert.deepEqual(statuses.slice(0, 5), [202, 202, 202, 202, 202]);
  assert.ok(statuses.slice(5).every((x) => x === 429), "the email is limited even when the address keeps changing");
  assert.equal(mail.sent.length, 5);
});

// =============================== two-step verification ===============================

test("two-step enrolment: setup stores only ciphertext, a wrong code enables nothing, the right one does and shows recovery codes once", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const setup = await json(await c.send(s.acct.mfaSetup, "POST", "/api/admin/me/mfa/setup", { body: {} }));
  const { secret, otpauthUri, qr } = setup.data;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.match(otpauthUri, /^otpauth:\/\/totp\//);
  assert.match(qr, /^data:image\/svg\+xml;base64,/);

  let row = await t.db.adminUser.findUniqueOrThrow({ where: { id } });
  assert.equal(row.mfaEnabledAt, null, "set up, not yet on");
  assert.match(row.mfaSecretCiphertext!, /^v1\./);
  assert.equal(row.mfaSecretCiphertext!.includes(secret), false, "never stored in clear");

  const bad = await c.send(s.acct.mfaEnable, "POST", "/api/admin/me/mfa/enable", { body: { code: "000000" } });
  assert.equal(bad.status, 400);
  assert.equal((await json(bad)).error.code, "invalid_code");
  assert.equal((await t.db.adminUser.findUniqueOrThrow({ where: { id } })).mfaEnabledAt, null);

  const good = await c.send(s.acct.mfaEnable, "POST", "/api/admin/me/mfa/enable", { body: { code: currentTotp(secret, clock) } });
  assert.equal(good.status, 200);
  const codes = (await json(good)).data.recoveryCodes as string[];
  assert.equal(codes.length, 10);
  row = await t.db.adminUser.findUniqueOrThrow({ where: { id } });
  assert.ok(row.mfaEnabledAt);
  const stored = await t.db.adminRecoveryCode.findMany({ where: { adminId: id } });
  assert.equal(stored.length, 10);
  for (const code of codes) assert.equal(stored.some((r) => r.codeHash === code || r.codeHash.includes(code.replace(/-/g, ""))), false, "recovery codes are stored hashed");
  assert.equal((await audit("admin.mfa.enable")).length, 1);
  const log = logs.join("\n");
  for (const secretValue of [secret, ...codes]) assert.equal(log.includes(secretValue), false);

  const again = await c.send(s.acct.mfaSetup, "POST", "/api/admin/me/mfa/setup", { body: {} });
  assert.equal(again.status, 409, "cannot replace a live authenticator without turning it off first");
  const security = await json(await c.send(s.acct.securityGet, "GET", "/api/admin/me/security"));
  assert.equal(security.data.security.mfaEnabled, true);
  assert.equal(security.data.security.codesRemaining, 10);
});

test("two-step enrolment: enabling without a pending setup, or with no ENCRYPTION_KEY, is refused", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const early = await c.send(s.acct.mfaEnable, "POST", "/api/admin/me/mfa/enable", { body: { code: "123456" } });
  assert.equal(early.status, 409);
  const noKey = stack({ ...OFF_ENV, ENCRYPTION_KEY: undefined });
  assert.equal((await c.send(noKey.acct.mfaSetup, "POST", "/api/admin/me/mfa/setup", { body: {} })).status, 503);
});

test("sign-in with two-step on: the password alone gives no session; a correct code does; the old session cookie is replaced", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  nextStep();
  const { c: browser, second } = await signInWithCode(s, "root@example.test", { code: currentTotp(secret, clock) });
  assert.equal(second.status, 200);
  assert.equal(browser.jar.size, 1);
  assert.equal((await browser.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200);
  assert.equal((await json(await browser.send(s.auth.adminMe, "GET", "/api/admin/me"))).admin.mfaEnabled, true);

  // fixation: a browser that already holds a session cookie has it ended when the second step completes
  const holder = new Client();
  holder.jar = new Map(browser.jar);
  const stale = holder.cookie;
  nextStep();
  const first = await holder.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } });
  const challenge = (await json(first)).challenge;
  assert.equal((await holder.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200, "the old session still works until the second step is done");
  await holder.send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge, code: currentTotp(secret, clock) } });
  assert.notEqual(holder.cookie, stale);
  const replay = new Client();
  replay.jar.set([...browser.jar.keys()][0], stale);
  assert.equal((await replay.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 401, "the previous session was ended");
  assert.equal(await t.db.authSession.count({ where: { adminId: id, revokedAt: null } }) >= 1, true);
});

test("sign-in with two-step on: a wrong code is refused, a captured code cannot be replayed, and a spent challenge is dead", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  nextStep();
  const good = currentTotp(secret, clock);

  const wrong = await signInWithCode(s, "root@example.test", { code: good === "000000" ? "111111" : "000000" });
  assert.equal(wrong.second.status, 401);
  assert.equal((await json(wrong.second)).error.code, "invalid_code");
  assert.equal(wrong.c.jar.size, 0);

  const ok = await signInWithCode(s, "root@example.test", { code: good });
  assert.equal(ok.second.status, 200);

  // the same code a second time (a shoulder-surfer, a phishing proxy) is refused even though it is still inside its window
  const replay = await signInWithCode(s, "root@example.test", { code: good });
  assert.equal(replay.second.status, 401);
  assert.equal(replay.c.jar.size, 0);

  // a challenge that already produced a session cannot produce another
  const reuse = await new Client().send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: ok.challenge, code: currentTotp(secret, clock, 1) } });
  assert.equal(reuse.status, 401);
  assert.equal((await json(reuse)).error.code, "invalid_challenge");
});

test("sign-in with two-step on: a challenge allows five guesses in total, then it is dead even for the right code", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  nextStep();
  const browser = new Client();
  const challenge = (await json(await browser.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } }))).challenge as string;
  const right = currentTotp(secret, clock);
  const wrong = right === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await browser.send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge, code: wrong } })).status, 401);
  const late = await browser.send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge, code: right } });
  assert.equal(late.status, 401);
  assert.equal((await json(late)).error.code, "invalid_challenge");
  assert.equal(browser.jar.size, 0);
});

test("sign-in with two-step on: an expired, forged or malformed challenge is refused with one message", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  nextStep();
  const first = await json(await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } }));
  advance(6 * 60_000); // the 5 minute challenge lifetime has passed
  const expired = await new Client().send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: first.challenge, code: currentTotp(secret, clock) } });
  const forged = await new Client().send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: "A".repeat(43), code: currentTotp(secret, clock) } });
  const malformed = await new Client().send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: "nope", code: "123456" } });
  for (const r of [expired, forged, malformed]) {
    assert.equal(r.status, 401);
    assert.equal((await json(r)).error.code, "invalid_challenge");
  }
  assert.equal((await new Client().send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: first.challenge } })).status, 400, "neither code nor recoveryCode");
  assert.equal((await new Client().send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge: first.challenge, code: "123456", recoveryCode: "abcd-efgh-ij23-4567" } })).status, 400, "both");
});

test("sign-in: a wrong password gives the same answer for an unknown address and a real one, with or without two-step", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  await enrol(s, c);
  await makeAdmin("plain@example.test", "admin");
  const answers = [];
  for (const email of ["nobody@example.test", "root@example.test", "plain@example.test"]) {
    const r = await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email, password: "definitely not the password" } });
    answers.push([r.status, JSON.stringify(await json(r))]);
  }
  assert.equal(new Set(answers.map((a) => a.join("|"))).size, 1);
});

test("recovery codes: one works once, a reused code is refused, the use is audited, and the count falls", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const { codes } = await enrol(s, c);
  nextStep();
  const used = await signInWithCode(s, "root@example.test", { recoveryCode: codes[0].toUpperCase().replace(/-/g, " ") });
  assert.equal(used.second.status, 200, "capitals and spaces are tolerated");
  const body = await json(used.second);
  assert.equal(body.recoveryCodeUsed, true);
  assert.equal(body.codesRemaining, 9);

  const reuse = await signInWithCode(s, "root@example.test", { recoveryCode: codes[0] });
  assert.equal(reuse.second.status, 401, "a spent recovery code is dead");
  assert.equal(reuse.c.jar.size, 0);
  assert.equal((await signInWithCode(s, "root@example.test", { recoveryCode: codes[1] })).second.status, 200, "the others still work");
  assert.equal((await signInWithCode(s, "root@example.test", { recoveryCode: "abcd-efgh-ij23-4567" })).second.status, 401, "a made-up code");

  const rows = await audit("admin.mfa.recovery_used");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].adminId, id);
  assert.equal(JSON.stringify(rows).includes(codes[0].replace(/-/g, "")), false);
  assert.equal(await t.db.adminRecoveryCode.count({ where: { adminId: id, usedAt: null } }), 8);
});

test("recovery codes still work when the authenticator secret cannot be read, and a TOTP code then fails closed", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const { secret, codes } = await enrol(s, c);
  nextStep();
  const rotated = stack({ ...OFF_ENV, ENCRYPTION_KEY: Buffer.alloc(32, 99).toString("base64") }); // the master key changed
  const byCode = await signInWithCode(rotated, "root@example.test", { code: currentTotp(secret, clock) });
  assert.equal(byCode.second.status, 503);
  assert.equal(byCode.c.jar.size, 0);
  assert.equal((await signInWithCode(rotated, "root@example.test", { recoveryCode: codes[2] })).second.status, 200);
});

test("regenerating recovery codes needs the password AND a code, replaces the whole set, and the old codes die", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const { secret, codes } = await enrol(s, c);
  const ask = (body: Record<string, unknown>) => c.send(s.acct.recoveryCodesRegenerate, "POST", "/api/admin/me/mfa/recovery-codes", { body });

  nextStep();
  assert.equal((await ask({ password: "wrong password here!!", code: currentTotp(secret, clock) })).status, 403);
  assert.equal((await ask({ password: PASSWORD, code: "000000" })).status, 403);
  assert.equal((await ask({ password: PASSWORD })).status, 400);
  const fresh = await ask({ password: PASSWORD, code: currentTotp(secret, clock) });
  assert.equal(fresh.status, 200);
  const newCodes = (await json(fresh)).data.recoveryCodes as string[];
  assert.equal(newCodes.length, 10);
  assert.equal(newCodes.some((n) => codes.includes(n)), false);
  assert.equal(await t.db.adminRecoveryCode.count({ where: { adminId: id } }), 10);
  assert.equal((await audit("admin.mfa.recovery_regenerate")).length, 1);

  nextStep();
  assert.equal((await signInWithCode(s, "root@example.test", { recoveryCode: codes[0] })).second.status, 401, "an old code no longer works");
  assert.equal((await signInWithCode(s, "root@example.test", { recoveryCode: newCodes[0] })).second.status, 200);
});

test("turning two-step off needs password + code, ends the other sessions, and is audited; it is refused where the deployment requires it", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  nextStep();
  const disable = (st: Stack, body: Record<string, unknown>) => c.send(st.acct.mfaDisable, "POST", "/api/admin/me/mfa/disable", { body });

  assert.equal((await disable(s, { password: "nope nope nope nope", code: currentTotp(secret, clock) })).status, 403);
  assert.equal((await disable(s, { password: PASSWORD, code: "000000" })).status, 403);
  assert.ok((await t.db.adminUser.findUniqueOrThrow({ where: { id } })).mfaEnabledAt, "still on after the failed attempts");

  const required = stack(REQUIRED_ENV);
  const refused = await disable(required, { password: PASSWORD, code: currentTotp(secret, clock) });
  assert.equal(refused.status, 409);
  assert.equal((await json(refused)).error.code, "mfa_required_by_policy");

  assert.equal((await disable(s, { password: PASSWORD, code: currentTotp(secret, clock) })).status, 200);
  const row = await t.db.adminUser.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([row.mfaEnabledAt, row.mfaSecretCiphertext, row.mfaLastStep], [null, null, null]);
  assert.equal(await t.db.adminRecoveryCode.count({ where: { adminId: id } }), 0);
  assert.equal((await audit("admin.mfa.disable")).length, 1);
  assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200, "the session that did it survives");
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } })).status, 200);
});

test("second-factor guesses are rate limited per administrator even when every request comes from a new address", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const { secret } = await enrol(s, c);
  nextStep();
  const wrong = currentTotp(secret, clock) === "000000" ? "111111" : "000000";
  let blocked = 0;
  for (let i = 0; i < 14; i++) {
    const browser = new Client();
    const challenge = (await json(await browser.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } }))).challenge as string;
    if (!challenge) {
      blocked++; // the per-email sign-in limiter engaged first
      continue;
    }
    if ((await browser.send(s.acct.adminMfaLogin, "POST", "/api/admin/auth/mfa", { body: { challenge, code: wrong } })).status === 429) blocked++;
  }
  assert.ok(blocked >= 1, "brute force is throttled by account, not just by address");
});

test("admin sign-in is limited per email as well as per address, with a rotated X-Forwarded-For", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  const codes: number[] = [];
  for (let i = 0; i < 13; i++) codes.push((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: "wrong wrong wrong wrong" }, ip: `172.16.0.${i}` })).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
  assert.ok(codes.slice(10).every((x) => x === 429), "the 11th try for one account is refused whatever address it comes from");
  // and it is its own budget: customer sign-in for the same address is not affected
  await registerAccount({ db: t.db, now: NOW, email: mail }, { email: "shopper@example.test", name: "Shopper", password: "a customer passphrase here" });
  assert.equal((await new Client().send(s.auth.login, "POST", "/api/auth/login", { body: { email: "shopper@example.test", password: "a customer passphrase here" } })).status, 200);
});

// =============================== mandatory two-step ===============================

test("where two-step is required, an administrator without it is shut out of every admin API except enrolment, then let in", async () => {
  const s = stack(REQUIRED_ENV);
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const closed = await c.send(s.admin.dashboard, "GET", "/api/admin/dashboard");
  assert.equal(closed.status, 403);
  assert.equal((await json(closed)).error.code, "mfa_required");
  assert.equal((await c.send(s.admin.adminUsers, "GET", "/api/admin/admin-users")).status, 403);
  assert.equal((await c.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "x@example.test", name: "X", role: "admin" } })).status, 403);

  assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200, "can see who they are");
  assert.equal((await c.send(s.acct.securityGet, "GET", "/api/admin/me/security")).status, 200);
  const { secret } = await enrol(s, c);
  assert.equal((await c.send(s.admin.dashboard, "GET", "/api/admin/dashboard")).status, 200, "enrolled: the console opens");
  assert.ok(secret);
});

test("in production ADMIN_MFA_REQUIRED=false does not open the console: an administrator without two-step is still shut out (fail closed)", async () => {
  for (const value of ["false", undefined]) {
    const s = stack({ ...OFF_ENV, NODE_ENV: "production", ADMIN_MFA_REQUIRED: value });
    const { c } = await signIn(s, `prod-${value ?? "unset"}@example.test`, "super_admin");
    const closed = await c.send(s.admin.dashboard, "GET", "/api/admin/dashboard");
    assert.equal(closed.status, 403, `ADMIN_MFA_REQUIRED=${value}`);
    assert.equal((await json(closed)).error.code, "mfa_required");
    assert.equal((await c.send(s.admin.adminUsers, "GET", "/api/admin/admin-users")).status, 403);
    // and the account cannot switch it off for itself while the policy is on
    assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200, "enrolment stays reachable");
  }
});

test("where two-step is NOT required, administrators without it work as before", async () => {
  const s = stack(OFF_ENV);
  const { c } = await signIn(s, "staff@example.test");
  assert.equal((await c.send(s.admin.dashboard, "GET", "/api/admin/dashboard")).status, 200);
});

test("super administrator resets another administrator's two-step: needs admins:manage, a reason, never works on oneself, and signs them out", async () => {
  const s = stack();
  const { c: root, id: rootId } = await signIn(s, "root@example.test", "super_admin");
  const { c: staff, id: staffId } = await signIn(s, "staff@example.test", "admin");
  await enrol(s, staff);
  assert.ok((await t.db.adminUser.findUniqueOrThrow({ where: { id: staffId } })).mfaEnabledAt);
  const path = `/api/admin/admin-users/${staffId}/reset-mfa`;
  const reset = (client: Client, id: string, body: unknown) => client.send(s.admin.adminMfaResetPost, "POST", `/api/admin/admin-users/${id}/reset-mfa`, { params: { id }, body });

  assert.equal((await reset(staff, staffId, { confirm: true, reason: "I did it" })).status, 403, "an ordinary administrator cannot");
  assert.equal((await reset(new Client(), staffId, { confirm: true, reason: "anon" })).status, 401);
  assert.equal((await reset(root, staffId, { confirm: true })).status, 400, "a reason is required");
  assert.equal((await reset(root, staffId, { reason: "Lost phone and codes" })).status, 400, "and an explicit confirm");
  assert.equal((await reset(root, rootId, { confirm: true, reason: "Resetting myself" })).status, 422, "not your own");
  assert.equal((await reset(root, "cnonexistent0000000000000", { confirm: true, reason: "Nobody" })).status, 404);

  const done = await reset(root, staffId, { confirm: true, reason: "Lost phone and codes" });
  assert.equal(done.status, 200, path);
  const row = await t.db.adminUser.findUniqueOrThrow({ where: { id: staffId } });
  assert.deepEqual([row.mfaEnabledAt, row.mfaSecretCiphertext], [null, null]);
  assert.equal(await t.db.adminRecoveryCode.count({ where: { adminId: staffId } }), 0);
  assert.equal(await liveSessions(staffId), 0);
  assert.equal((await staff.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 401);
  const entries = await audit("admin.mfa.reset");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].adminId, rootId);
  assert.equal(entries[0].entityId, staffId);
  assert.equal((entries[0].metadata as Record<string, unknown>).reason, "Lost phone and codes");
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "staff@example.test", password: PASSWORD } })).status, 200, "password sign-in works again, with no code");
});

// =============================== invitations ===============================

test("invitation: only a super administrator can invite; the role must be explicit; nothing is granted by default", async () => {
  const s = stack();
  const { c: root } = await signIn(s, "root@example.test", "super_admin");
  const { c: staff } = await signIn(s, "staff@example.test", "admin");
  const body = { email: "New.Person@Example.test", name: "New Person", role: "admin" };
  assert.equal((await new Client().send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body })).status, 401);
  assert.equal((await staff.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body })).status, 403);
  assert.equal((await staff.send(s.admin.invitations, "GET", "/api/admin/invitations")).status, 403);
  assert.equal((await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "a@example.test", name: "A" } })).status, 400, "no role, no invitation");
  assert.equal((await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { ...body, role: "owner" } })).status, 400);
  assert.equal((await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { ...body, extra: 1 } })).status, 400);
  assert.equal(await t.db.adminInvitation.count(), 0);

  const ok = await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body });
  assert.equal(ok.status, 201);
  const data = (await json(ok)).data;
  assert.equal(data.delivery, "email");
  assert.equal(data.inviteUrl, undefined, "emailed: the link is not also handed to the inviter");
  assert.equal(mail.last("admin_invitation")?.to, "new.person@example.test");
  assert.equal(mail.last("admin_invitation")?.role, "admin");
  const inv = await t.db.adminInvitation.findFirstOrThrow();
  assert.equal(inv.email, "new.person@example.test");
  assert.notEqual(inv.tokenHash, mail.last("admin_invitation")!.token);
  assert.equal((await audit("admin.invite")).length, 1);

  const list = await json(await root.send(s.admin.invitations, "GET", "/api/admin/invitations"));
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].state, "pending");
  assert.equal(JSON.stringify(list).includes("tokenHash"), false);
});

test("invitation: with no email provider the link is returned once for manual hand-over, and nothing claims it was emailed", async () => {
  const s = stack(OFF_ENV, unconfiguredSender);
  const { c: root } = await signIn(s, "root@example.test", "super_admin");
  const res = await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "new@example.test", name: "New Person", role: "admin" } });
  assert.equal(res.status, 201);
  const data = (await json(res)).data;
  assert.equal(data.delivery, "manual");
  assert.match(data.inviteUrl, new RegExp(`^${SITE}/admin/accept-invite#token=[A-Za-z0-9_-]{43}$`), "a fragment, so the token never reaches a server log");
  const token = data.inviteUrl.split("#token=")[1];
  assert.equal(JSON.stringify(logs).includes(token), false);
  const list = JSON.stringify(await json(await root.send(s.admin.invitations, "GET", "/api/admin/invitations")));
  assert.equal(list.includes(token), false, "the link cannot be read back later");
  assert.equal(await t.db.adminUser.count({ where: { email: "new@example.test" } }), 0, "no account until the invitee accepts");
});

test("invitation: acceptance creates exactly the invited role with the invitee's own password, once, and is audited", async () => {
  const s = stack();
  const { c: root } = await signIn(s, "root@example.test", "super_admin");
  await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "new@example.test", name: "New Person", role: "admin" } });
  const token = mail.last("admin_invitation")!.token;
  const accept = (password: string, tok = token) => new Client().send(s.acct.adminAcceptInvite, "POST", "/api/admin/auth/accept-invite", { body: { token: tok, password } });

  const weak = await accept("short");
  assert.equal(weak.status, 400);
  assert.equal(await t.db.adminUser.count({ where: { email: "new@example.test" } }), 0, "a weak password does not burn the invitation");
  assert.equal((await accept(NEW_PASSWORD, "B".repeat(43))).status, 400);

  const ok = await accept(NEW_PASSWORD);
  assert.equal(ok.status, 201);
  const created = await t.db.adminUser.findUniqueOrThrow({ where: { email: "new@example.test" } });
  assert.deepEqual([created.role, created.name, created.status], ["admin", "New Person", "active"]);
  assert.match(created.passwordHash, /^scrypt\$/);
  assert.equal(await liveSessions(created.id), 0, "accepting does not sign anyone in");

  const again = await accept("a different passphrase 55");
  assert.equal(again.status, 400, "single use");
  assert.deepEqual((await json(again)).error.code, "invalid_token");
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "new@example.test", password: NEW_PASSWORD } })).status, 200);
  const rows = await audit("admin.invite.accept");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].adminId, created.id);
  assert.equal(JSON.stringify(rows[0].metadata).includes(NEW_PASSWORD), false);
  const list = await json(await root.send(s.admin.invitations, "GET", "/api/admin/invitations"));
  assert.equal(list.data[0].state, "accepted");
});

test("invitation: a super_admin invitation yields a super_admin only because the inviter said so; an admin one can never become one", async () => {
  const s = stack();
  const { c: root } = await signIn(s, "root@example.test", "super_admin");
  await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "boss2@example.test", name: "Boss Two", role: "super_admin" } });
  await new Client().send(s.acct.adminAcceptInvite, "POST", "/api/admin/auth/accept-invite", { body: { token: mail.last("admin_invitation")!.token, password: NEW_PASSWORD } });
  assert.equal((await t.db.adminUser.findUniqueOrThrow({ where: { email: "boss2@example.test" } })).role, "super_admin");

  await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "plain@example.test", name: "Plain", role: "admin" } });
  const r = await new Client().send(s.acct.adminAcceptInvite, "POST", "/api/admin/auth/accept-invite", { body: { token: mail.last("admin_invitation")!.token, password: NEW_PASSWORD, role: "super_admin" } });
  assert.equal(r.status, 400, "the invitee cannot choose or upgrade the role");
  assert.equal(await t.db.adminUser.count({ where: { email: "plain@example.test" } }), 0);
});

test("invitation: an expired, withdrawn or replaced link is refused, and so is one for an address that is already an administrator", async () => {
  const s = stack();
  const { c: root } = await signIn(s, "root@example.test", "super_admin");
  const invite = (email: string) => root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email, name: "Some One", role: "admin" } });
  const accept = (token: string) => new Client().send(s.acct.adminAcceptInvite, "POST", "/api/admin/auth/accept-invite", { body: { token, password: NEW_PASSWORD } });

  assert.equal((await invite("root@example.test")).status, 409, "already an administrator");

  await invite("a@example.test");
  const first = mail.last("admin_invitation")!.token;
  await invite("a@example.test"); // re-inviting replaces
  const second = mail.last("admin_invitation")!.token;
  assert.equal((await accept(first)).status, 400, "the replaced link is dead");

  await invite("b@example.test");
  const withdrawn = mail.last("admin_invitation")!.token;
  const id = (await t.db.adminInvitation.findFirstOrThrow({ where: { email: "b@example.test" } })).id;
  assert.equal((await root.send(s.admin.adminInviteDelete, "DELETE", `/api/admin/invitations/${id}`, { params: { id } })).status, 200);
  assert.equal((await accept(withdrawn)).status, 400, "the withdrawn link is dead");
  assert.equal((await root.send(s.admin.adminInviteDelete, "DELETE", `/api/admin/invitations/${id}`, { params: { id } })).status, 409, "withdrawing twice is a conflict");
  assert.equal((await audit("admin.invite.revoke")).length, 1);

  advance(3 * 24 * 3600_000 + 60_000);
  const { c: root2 } = await signIn(s, "root2@example.test", "super_admin");
  assert.equal(root2.jar.size, 1);
  const expired = await accept(second);
  assert.equal(expired.status, 400, "past its 3 day life");
  assert.equal(await t.db.adminUser.count({ where: { email: "a@example.test" } }), 0);
  const states = (await json(await root2.send(s.admin.invitations, "GET", "/api/admin/invitations"))).data.map((r: { email: string; state: string }) => `${r.email}:${r.state}`).sort();
  assert.deepEqual(states, ["a@example.test:expired", "a@example.test:revoked", "b@example.test:revoked"]);
});

test("invitation: if the address becomes an administrator before the link is used, acceptance is refused and the existing account is untouched", async () => {
  const s = stack();
  const { c: root } = await signIn(s, "root@example.test", "super_admin");
  await root.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "race@example.test", name: "Race", role: "super_admin" } });
  const token = mail.last("admin_invitation")!.token;
  const existing = await makeAdmin("race@example.test", "admin", "the original passphrase 1");
  const res = await new Client().send(s.acct.adminAcceptInvite, "POST", "/api/admin/auth/accept-invite", { body: { token, password: NEW_PASSWORD } });
  assert.equal(res.status, 400);
  const row = await t.db.adminUser.findUniqueOrThrow({ where: { id: existing } });
  assert.equal(row.role, "admin", "no privilege escalation through a stale invitation");
  assert.equal((await new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "race@example.test", password: "the original passphrase 1" } })).status, 200);
});

test("invitation: accepting is rate limited per address", async () => {
  const s = stack();
  const out: number[] = [];
  for (let i = 0; i < 7; i++) out.push((await new Client().send(s.acct.adminAcceptInvite, "POST", "/api/admin/auth/accept-invite", { body: { token: "A".repeat(43), password: NEW_PASSWORD }, ip: "203.0.113.9" })).status);
  assert.deepEqual(out, [400, 400, 400, 400, 400, 429, 429]);
});

// =============================== sessions ===============================

test("sessions: the list shows the administrator's own live sessions with the current one marked, and never a token", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "staff@example.test");
  const second = new Client();
  await second.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "staff@example.test", password: PASSWORD } });
  const { id: otherId } = await signIn(s, "other@example.test");

  const res = await json(await c.send(s.acct.securityGet, "GET", "/api/admin/me/security"));
  const sessions = res.data.sessions as { id: string; current: boolean; device: string }[];
  assert.equal(sessions.length, 2);
  assert.equal(sessions.filter((x) => x.current).length, 1);
  assert.equal(sessions[0].device, "Chrome on Windows");
  const raw = JSON.stringify(res);
  for (const jar of [c, second]) assert.equal(raw.includes(jar.cookie), false, "no session token in the response");
  const hashes = (await t.db.authSession.findMany({ where: { adminId: id } })).map((x) => x.tokenHash);
  for (const h of hashes) assert.equal(raw.includes(h), false, "and no token hash either");
  assert.equal(sessions.some((x) => x.id === otherId), false);

  advance(31 * 60_000); // 30 minute idle limit passes: the lapsed sessions are not listed
  assert.equal((await c.send(s.acct.securityGet, "GET", "/api/admin/me/security")).status, 401);
});

test("sessions: revoke one of your own; not the current one; not someone else's; revoke all others keeps this one", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "staff@example.test");
  const b = new Client();
  const cc = new Client();
  for (const x of [b, cc]) await x.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "staff@example.test", password: PASSWORD } });
  const { c: stranger, id: strangerId } = await signIn(s, "stranger@example.test");
  const list = (await json(await c.send(s.acct.securityGet, "GET", "/api/admin/me/security"))).data.sessions as { id: string; current: boolean }[];
  const current = list.find((x) => x.current)!;
  const others = list.filter((x) => !x.current);
  const revoke = (client: Client, sid: string) => client.send(s.acct.sessionRevoke, "DELETE", `/api/admin/me/sessions/${sid}`, { params: { id: sid } });

  assert.equal((await revoke(c, current.id)).status, 409, "use sign-out for the current session");
  const strangerSession = (await t.db.authSession.findFirstOrThrow({ where: { adminId: strangerId } })).id;
  assert.equal((await revoke(c, strangerSession)).status, 404, "someone else's session looks like it does not exist");
  assert.equal(await liveSessions(strangerId), 1);
  assert.equal((await stranger.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200);
  assert.equal((await revoke(c, "not-an-id")).status, 404);

  assert.equal((await revoke(c, others[0].id)).status, 200);
  assert.equal((await revoke(c, others[0].id)).status, 404, "already ended");
  assert.equal(await liveSessions(id), 2);

  const res = await c.send(s.acct.sessionsRevokeOthers, "POST", "/api/admin/me/sessions/revoke-others", { body: {} });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).data.revoked, 1);
  assert.equal(await liveSessions(id), 1);
  assert.equal((await c.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 200);
  assert.equal((await b.send(s.auth.adminMe, "GET", "/api/admin/me")).status, 401);
  assert.equal((await audit("admin.session.revoke")).length, 2);
});

// =============================== authorization and privacy sweep ===============================

test("every new signed-in route refuses anonymous callers (401) and customers (403), and every mutation refuses a missing Origin", async () => {
  const s = stack();
  await registerAccount({ db: t.db, now: NOW, email: mail }, { email: "shopper@example.test", name: "Shopper", password: "a customer passphrase here" });
  const shopper = new Client();
  await shopper.send(s.auth.login, "POST", "/api/auth/login", { body: { email: "shopper@example.test", password: "a customer passphrase here" } });
  const { c: staff } = await signIn(s, "staff@example.test");
  const routes: [Handler, string, string, unknown, Record<string, string>?][] = [
    [s.acct.securityGet, "GET", "/api/admin/me/security", undefined],
    [s.acct.passwordChange, "POST", "/api/admin/me/password", { currentPassword: "x", newPassword: "y" }],
    [s.acct.sessionRevoke, "DELETE", "/api/admin/me/sessions/x1", undefined, { id: "x1" }],
    [s.acct.sessionsRevokeOthers, "POST", "/api/admin/me/sessions/revoke-others", {}],
    [s.acct.mfaSetup, "POST", "/api/admin/me/mfa/setup", {}],
    [s.acct.mfaEnable, "POST", "/api/admin/me/mfa/enable", { code: "123456" }],
    [s.acct.mfaDisable, "POST", "/api/admin/me/mfa/disable", { password: "x", code: "123456" }],
    [s.acct.recoveryCodesRegenerate, "POST", "/api/admin/me/mfa/recovery-codes", { password: "x", code: "123456" }],
  ];
  for (const [h, method, path, body, params] of routes) {
    assert.equal((await new Client().send(h, method, path, { body, params })).status, 401, `anon ${method} ${path}`);
    assert.equal((await shopper.send(h, method, path, { body, params })).status, 403, `customer ${method} ${path}`);
    if (method !== "GET") assert.equal((await staff.send(h, method, path, { body, params, origin: null })).status, 403, `no origin ${method} ${path}`);
  }
});

test("a customer session cannot reach the administrator account API, and an administrator session cannot reach the customer one", async () => {
  const s = stack();
  const { c } = await signIn(s, "staff@example.test");
  assert.equal((await c.send(s.auth.profileGet, "GET", "/api/customer")).status, 401);
  assert.equal((await c.send(s.auth.passwordChange, "POST", "/api/customer/password", { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } })).status, 401);
});

test("the audit records of the whole lifecycle contain no password, token, code or secret", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  const { secret, codes } = await enrol(s, c);
  await c.send(s.acct.passwordChange, "POST", "/api/admin/me/password", { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
  await c.send(s.admin.adminInvitePost, "POST", "/api/admin/invitations", { body: { email: "n@example.test", name: "New", role: "admin" } });
  const everything = JSON.stringify(await t.db.adminAuditLog.findMany()) + logs.join("\n");
  for (const secretValue of [PASSWORD, NEW_PASSWORD, secret, mail.last("admin_invitation")!.token, ...codes, ...codes.map((x) => x.replace(/-/g, ""))]) assert.equal(everything.includes(secretValue), false);
});

// =============================== sign-in events in the audit log (Phase A, task 5) ===============================
// Before: only data-changing actions and MFA changes were audited; a sign-in, a failed sign-in and a sign-out left no trace.

const auditRows = (action: string) => t.db.adminAuditLog.findMany({ where: { action }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const login = (s: Stack, email: string, password: string, headers?: Record<string, string>) => new Client().send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email, password }, headers });

test("audit: a successful sign-in is recorded once, attributed, with the request id and the coarse client, and nothing secret", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  const c = new Client();
  const res = await c.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD }, headers: { "x-request-id": "req-login-0001" } });
  assert.equal(res.status, 200);
  const rows = await auditRows("admin.login");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].adminEmail, rows[0].entityType, rows[0].correlationId], ["root@example.test", "AdminUser", "req-login-0001"]);
  assert.deepEqual(rows[0].metadata, { method: "password", client: "Chrome on Windows" });
  assert.equal(rows[0].entityId, rows[0].adminId);
  const everything = JSON.stringify(await t.db.adminAuditLog.findMany()) + logs.join("\n");
  assert.equal(everything.includes(PASSWORD), false, "the password is nowhere");
  assert.equal(everything.includes(c.cookie.split("=").pop() ?? "never"), false, "the session token is nowhere");
  assert.equal((await auditRows("admin.login.failed")).length, 0);
});

test("audit: a refused sign-in of a REAL administrator is recorded (reason only), an unknown address is not, and the answer is identical either way", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  const wrong = "definitely not the password";
  const known = await login(s, "root@example.test", wrong);
  const unknown = await login(s, "nobody@example.test", wrong);
  assert.deepEqual([known.status, await json(known)], [unknown.status, await json(unknown)], "no enumeration through the answer");
  const rows = await auditRows("admin.login.failed");
  assert.equal(rows.length, 1, "only the real account has a row");
  assert.deepEqual([rows[0].adminEmail, rows[0].metadata], ["root@example.test", { reason: "wrong_password", client: "Chrome on Windows" }]);
  const dump = JSON.stringify(await t.db.adminAuditLog.findMany()) + logs.join("\n");
  assert.equal(dump.includes(wrong), false, "what was typed is never stored");
  assert.equal(dump.includes("nobody@example.test"), false, "an unknown address is not written anywhere");
  assert.ok(logs.some((l) => l.includes("admin.login.failed") && l.includes("unknown_account")), "the unknown attempt is still logged (without the address)");
  assert.equal((await auditRows("admin.login")).length, 0, "a refusal is not a sign-in");
});

test("audit: repeated failures for one account write one row per reason per window (the audit table only grows), but every one is still refused", async () => {
  const s = stack();
  await makeAdmin("root@example.test", "super_admin");
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await login(s, "root@example.test", `wrong wrong wrong ${i}`)).status);
  assert.deepEqual(codes, Array(6).fill(401));
  assert.equal((await auditRows("admin.login.failed")).length, 1);
  // after the window a new failure is recorded again (the window is judged by the database clock that stamps the rows)
  await t.sql(`ALTER TABLE "AdminAuditLog" DISABLE TRIGGER USER`);
  await t.sql(`UPDATE "AdminAuditLog" SET "createdAt" = (now() AT TIME ZONE 'UTC') - interval '6 minutes' WHERE "action" = 'admin.login.failed'`);
  await t.sql(`ALTER TABLE "AdminAuditLog" ENABLE TRIGGER USER`);
  assert.equal((await login(s, "root@example.test", "wrong again here")).status, 401);
  assert.equal((await auditRows("admin.login.failed")).length, 2);
});

test("audit: a disabled administrator's sign-in is refused like any other and recorded as account_disabled", async () => {
  const s = stack();
  const id = await makeAdmin("gone@example.test", "admin");
  await t.db.adminUser.update({ where: { id }, data: { status: "disabled" } });
  const res = await login(s, "gone@example.test", PASSWORD);
  assert.equal(res.status, 401);
  assert.deepEqual((await auditRows("admin.login.failed")).map((r) => r.metadata), [{ reason: "account_disabled", client: "Chrome on Windows" }]);
  assert.equal(await t.db.authSession.count({ where: { adminId: id } }), 0);
});

test("audit: sign-out is recorded once and only when a live admin session was ended; a repeat, no cookie or a customer cookie record nothing", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const cookie = c.cookie;
  assert.equal((await new Client().send(s.auth.adminLogout, "POST", "/api/admin/auth/logout", { body: {} })).status, 200, "no cookie");
  assert.equal((await auditRows("admin.logout")).length, 0);
  assert.equal((await c.send(s.auth.adminLogout, "POST", "/api/admin/auth/logout", { body: {}, headers: { "x-request-id": "req-logout-001" } })).status, 200);
  const rows = await auditRows("admin.logout");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].adminId, rows[0].adminEmail, rows[0].correlationId, rows[0].metadata], [id, "root@example.test", "req-logout-001", {}]);
  assert.equal(await liveSessions(id), 0, "the session really ended");
  const replay = new Client();
  replay.jar.set(cookie.split("=")[0], cookie.slice(cookie.indexOf("=") + 1));
  assert.equal((await replay.send(s.auth.adminLogout, "POST", "/api/admin/auth/logout", { body: {} })).status, 200);
  assert.equal((await auditRows("admin.logout")).length, 1, "a repeat sign-out with the dead cookie writes nothing");
  // a customer's session cookie presented to the admin sign-out is not an admin sign-out
  await registerAccount({ db: t.db, now: NOW, email: mail }, { email: "shopper@example.test", name: "Shopper", password: "a customer passphrase here" });
  const shopper = new Client();
  assert.equal((await shopper.send(s.auth.login, "POST", "/api/auth/login", { body: { email: "shopper@example.test", password: "a customer passphrase here" } })).status, 200);
  await shopper.send(s.auth.adminLogout, "POST", "/api/admin/auth/logout", { body: {} });
  assert.equal((await auditRows("admin.logout")).length, 1);
});

test("audit: with two-step the password step is NOT a sign-in; a wrong code is a recorded failure; TOTP and recovery sign-ins are recorded with their method", async () => {
  const s = stack();
  const { c, id } = await signIn(s, "root@example.test", "super_admin");
  const { secret, codes } = await enrol(s, c);
  const before = (await auditRows("admin.login")).length;
  nextStep();
  const first = new Client();
  assert.equal((await first.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } })).status, 200);
  assert.equal((await auditRows("admin.login")).length, before, "password alone created no session and no sign-in record");

  const wrong = currentTotp(secret, clock) === "000000" ? "111111" : "000000";
  assert.equal((await signInWithCode(s, "root@example.test", { code: wrong })).second.status, 401);
  assert.deepEqual((await auditRows("admin.login.failed")).map((r) => (r.metadata as { reason: string }).reason), ["second_factor_invalid"]);
  assert.equal((await auditRows("admin.login")).length, before);

  const ok = await signInWithCode(s, "root@example.test", { code: currentTotp(secret, clock) });
  assert.equal(ok.second.status, 200);
  nextStep();
  const viaRecovery = await signInWithCode(s, "root@example.test", { recoveryCode: codes[0] });
  assert.equal(viaRecovery.second.status, 200);
  const methods = (await auditRows("admin.login")).slice(before).map((r) => (r.metadata as { method: string }).method);
  assert.deepEqual(methods, ["totp", "recovery"]);
  assert.equal((await auditRows("admin.mfa.recovery_used")).length, 1, "the existing recovery event is kept");
  const dump = JSON.stringify(await t.db.adminAuditLog.findMany()) + logs.join("\n");
  for (const secretValue of [PASSWORD, wrong === "000000" ? "never-matches-this" : wrong, currentTotp(secret, clock), secret, ...codes, ...codes.map((x) => x.replace(/-/g, ""))]) assert.equal(dump.includes(secretValue), false, "no secret in the audit log or the logs");
  assert.ok(id);
});

test("audit: a sign-in and its record commit together (if the record cannot be written, no session exists); a failed-sign-in record never changes the answer", async () => {
  const s = stack();
  const id = await makeAdmin("root@example.test", "super_admin");
  await t.sql(`CREATE FUNCTION test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit refused for the test'; END $$`);
  await t.sql(`CREATE TRIGGER test_refuse_login BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW WHEN (NEW."action" = 'admin.login') EXECUTE FUNCTION test_refuse_audit()`);
  const refused = await login(s, "root@example.test", PASSWORD);
  assert.notEqual(refused.status, 200, "no record, no sign-in");
  assert.equal(refused.headers.getSetCookie().length, 0, "no cookie was issued");
  assert.equal(await t.db.authSession.count({ where: { adminId: id } }), 0, "the session was rolled back with the record");
  await t.sql(`DROP TRIGGER test_refuse_login ON "AdminAuditLog"`);
  // the failure record is best effort: even if it cannot be written, the answer is the usual refusal
  await t.sql(`CREATE TRIGGER test_refuse_failed BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW WHEN (NEW."action" = 'admin.login.failed') EXECUTE FUNCTION test_refuse_audit()`);
  const failed = await login(s, "root@example.test", "wrong wrong wrong wrong");
  assert.equal(failed.status, 401);
  assert.equal((await auditRows("admin.login.failed")).length, 0);
  await t.sql(`DROP TRIGGER test_refuse_failed ON "AdminAuditLog"`);
  await t.sql(`DROP FUNCTION test_refuse_audit()`);
  assert.equal((await login(s, "root@example.test", PASSWORD)).status, 200, "and it works again once the record can be written");
});

test("audit: the new events appear in the audit API and can be filtered by prefix", async () => {
  const s = stack();
  const { c } = await signIn(s, "root@example.test", "super_admin");
  await login(s, "root@example.test", "wrong wrong wrong wrong");
  await c.send(s.auth.adminLogout, "POST", "/api/admin/auth/logout", { body: {} });
  const viewer = new Client();
  await viewer.send(s.auth.adminLogin, "POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: PASSWORD } });
  const list = await json(await viewer.send(s.admin.audit, "GET", "/api/admin/audit?action=admin.&pageSize=100"));
  const actions = (list.data as { action: string }[]).map((r) => r.action);
  assert.ok(actions.includes("admin.logout") && actions.includes("admin.login.failed") && actions.includes("admin.login"), JSON.stringify(actions));
});
