// Rate limits for customer email verification, resending the verification email and changing the password (backlog B6), driven through
// the REAL route handlers against a real PostgreSQL. The counters live in the database, so every test that needs "another server
// instance" simply builds a second set of handlers: the two share nothing but the database, exactly like two production instances.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { MemoryEmailSender } from "../auth/email";
import { cookieName } from "../auth/cookies";
import { DEFAULT_LIMITS } from "../rateLimit";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ENABLED_ENV, NOW, realAuthDeps, SITE } from "../testing/fixtures";
import { buildAuthHandlers } from "./authHandlers";

let t: TestDatabase;
let clock = NOW;
const mail = new MemoryEmailSender();
const PW = "correct horse battery staple";
const NEW_PW = "a brand new passphrase 42";
const HOUR_MS = 3_600_000;

before(async () => {
  t = await startTestDatabase();
  setLogSink(() => {});
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  clock = NOW;
  mail.sent.length = 0;
});

const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A set of handlers as ONE server instance would build them. Calling this twice gives two instances that share only the database. */
const instance = (limits?: Record<string, { limit: number; windowSec: number }>, extraEnv: Record<string, string> = {}) =>
  buildAuthHandlers(realAuthDeps(t.db, { env: { ...ENABLED_ENV, COMMERCE_ENABLED: "false", ...extraEnv, ...(limits ? { RATE_LIMITS: JSON.stringify(limits) } : {}) }, now: () => clock, email: mail }));
type Handlers = ReturnType<typeof instance>;

interface Customer {
  email: string;
  cookie: string;
}

/** Registers a customer (which signs them in) and returns the session cookie, as a browser would keep it. */
async function signUp(email: string, ip = "198.51.100.200"): Promise<Customer> {
  const res = await instance().register(new Request(`${SITE}/api/auth/register`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ email, name: "Test Person", password: PW }) }));
  assert.equal(res.status, 201, `registering ${email}`);
  const pair = res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith(`${cookieName("customer", true)}=`));
  assert.ok(pair, "registration issued a session cookie");
  return { email, cookie: pair };
}

const post = (path: string, o: { body?: unknown; cookie?: string; ip?: string } = {}) =>
  new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { origin: SITE, "x-forwarded-for": o.ip ?? "203.0.113.5", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.cookie ? { cookie: o.cookie } : {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });

const resend = (h: Handlers, c: Customer, ip?: string) => h.resendVerification(post("/api/auth/resend-verification", { body: {}, cookie: c.cookie, ip }));
const verify = (h: Handlers, token: string, ip?: string) => h.verifyEmail(post("/api/auth/verify-email", { body: { token }, ip }));
const change = (h: Handlers, c: Customer, currentPassword = "definitely the wrong password") => h.passwordChange(post("/api/customer/password", { body: { currentPassword, newPassword: NEW_PW }, cookie: c.cookie }));
const forgot = (h: Handlers, email: string, ip?: string) => h.forgotPassword(post("/api/auth/forgot-password", { body: { email }, ip }));

const BOGUS_TOKEN = "A".repeat(43);
let seq = 0;
const statuses = (rs: Response[]) => rs.map((r) => r.status);
const count = (rs: Response[], status: number) => rs.filter((r) => r.status === status).length;
const verificationsSent = () => mail.sent.filter((m) => m.kind === "verification").length;

test("the configured defaults are the approved ones, and each limiter has its own name", () => {
  assert.deepEqual(
    { v: DEFAULT_LIMITS.verifyEmail, r: DEFAULT_LIMITS.resendVerification, ra: DEFAULT_LIMITS.resendVerificationAddress, p: DEFAULT_LIMITS.passwordChange },
    { v: { limit: 20, windowSec: 3600 }, r: { limit: 5, windowSec: 3600 }, ra: { limit: 20, windowSec: 3600 }, p: { limit: 10, windowSec: 3600 } },
  );
});

// ---------- normal use is not disturbed ----------

test("normal use: verifying with a real link, one resend and a correct password change all succeed", async () => {
  const h = instance();
  const ann = await signUp("ann@example.test");
  assert.equal((await resend(h, ann)).status, 202);
  assert.equal(verificationsSent(), 2, "registration sent one link and the resend sent another");
  const token = mail.last("verification", "ann@example.test")!.token;
  const ok = await verify(h, token);
  assert.equal(ok.status, 200);
  assert.deepEqual(await json(ok), { verified: true });
  const changed = await change(h, ann, PW);
  assert.equal(changed.status, 200);
  assert.equal((await verify(h, token)).status, 400, "an already-used link is an ordinary 400, not a limiter response");
});

// ---------- repeated requests: 429 + Retry-After, then a reset ----------

test("resend-verification: the account budget is 5 an hour; the 6th gets 429 with a usable Retry-After, and the budget returns with the window", async () => {
  const h = instance();
  const ann = await signUp("ann@example.test");
  advance(10 * 60_000); // 10:10 inside the 10:00-11:00 window
  const results: Response[] = [];
  for (let i = 0; i < 5; i++) results.push(await resend(h, ann));
  assert.deepEqual(statuses(results), [202, 202, 202, 202, 202]);
  const sentBefore = verificationsSent();
  const blocked = await resend(h, ann);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), String(50 * 60), "Retry-After is the time left in the window, in whole seconds");
  assert.equal(blocked.headers.get("cache-control"), "no-store");
  assert.deepEqual(await json(blocked), { error: { code: "rate_limited", message: "Too many attempts. Please wait and try again." } });
  assert.equal(verificationsSent(), sentBefore, "a refused request sends no email and writes no token");
  assert.equal((await resend(h, ann)).status, 429, "still refused until the window ends");

  advance(49 * 60_000 + 59_000); // 10:59:59 - still the same window
  assert.equal((await resend(h, ann)).status, 429);
  advance(2_000); // 11:00:01 - a new window
  assert.equal((await resend(h, ann)).status, 202, "the allowance is back once the window has passed");
});

test("verify-email: the 21st attempt from one address in an hour gets 429 whatever the token; the next window allows again", async () => {
  const h = instance();
  const res: Response[] = [];
  for (let i = 0; i < 21; i++) res.push(await verify(h, BOGUS_TOKEN));
  assert.equal(count(res, 400), 20);
  assert.equal(res[20].status, 429);
  assert.ok(Number(res[20].headers.get("retry-after")) >= 1 && Number(res[20].headers.get("retry-after")) <= 3600);
  assert.equal(res[20].headers.get("retry-after"), String(3600), "the first request of the window is at its start, so a full window remains");
  // A VALID token is refused too while limited: the limiter cannot be used to tell good tokens from bad ones.
  await signUp("ann@example.test", "198.51.100.201");
  const good = mail.last("verification", "ann@example.test")!.token;
  assert.equal((await verify(h, good)).status, 429);
  assert.equal((await verify(h, good, "203.0.113.99")).status, 200, "a different address is unaffected, and the refused attempt did not spend the token");
  advance(HOUR_MS);
  assert.equal((await verify(h, BOGUS_TOKEN)).status, 400, "the next window allows attempts again");
});

test("password change: wrong-password guesses are limited to 10 an hour per account; the 11th gets 429 even with the right password", async () => {
  const h = instance();
  const ann = await signUp("ann@example.test");
  const res: Response[] = [];
  for (let i = 0; i < 10; i++) res.push(await change(h, ann));
  assert.deepEqual([...new Set(statuses(res))], [403]);
  const blocked = await change(h, ann, PW);
  assert.equal(blocked.status, 429, "once the budget is spent not even the correct password is tried");
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  advance(HOUR_MS);
  assert.equal((await change(h, ann, PW)).status, 200, "and a legitimate change works again in the next window");
});

// ---------- concurrency against real PostgreSQL, across independent server instances ----------

test("concurrent requests: exactly the configured number succeed, even when spread over separate server instances", async () => {
  const limits = { verifyEmail: { limit: 5, windowSec: 3600 }, resendVerification: { limit: 5, windowSec: 3600 }, passwordChange: { limit: 7, windowSec: 3600 } };
  const ann = await signUp("ann@example.test");
  const sentBefore = verificationsSent();

  const resends = await Promise.all(Array.from({ length: 25 }, () => resend(instance(limits), ann, `192.0.2.${1 + Math.floor(Math.random() * 200)}`))); // different addresses: only the account budget can be what limits
  assert.equal(count(resends, 202), 5, `exactly 5 resends succeeded (got ${JSON.stringify(statuses(resends))})`);
  assert.equal(count(resends, 429), 20);
  assert.equal(verificationsSent() - sentBefore, 5, "and exactly 5 emails went out");

  const verifies = await Promise.all(Array.from({ length: 25 }, () => verify(instance(limits), BOGUS_TOKEN)));
  assert.equal(count(verifies, 400), 5, `exactly 5 verify attempts were processed (got ${JSON.stringify(statuses(verifies))})`);
  assert.equal(count(verifies, 429), 20);

  const changes = await Promise.all(Array.from({ length: 25 }, () => change(instance(limits), ann)));
  assert.equal(count(changes, 403), 7, `exactly 7 password attempts were processed (got ${JSON.stringify(statuses(changes))})`);
  assert.equal(count(changes, 429), 18);
});

test("concurrent requests with the DEFAULT limits: exactly 20 verify-email attempts and exactly 5 resends get through", async () => {
  const ann = await signUp("ann@example.test");
  const verifies = await Promise.all(Array.from({ length: 40 }, () => verify(instance(), BOGUS_TOKEN)));
  assert.equal(count(verifies, 400), 20);
  assert.equal(count(verifies, 429), 20);
  const resends = await Promise.all(Array.from({ length: 12 }, () => resend(instance(), ann)));
  assert.equal(count(resends, 202), 5);
  assert.equal(count(resends, 429), 7);
});

// ---------- accounts and addresses do not exhaust each other ----------

test("one account cannot exhaust another account's resend allowance, from the same address or a different one", async () => {
  const h = instance();
  const ann = await signUp("ann@example.test");
  const bob = await signUp("bob@example.test");
  const SAME = "203.0.113.5";
  // Ann hammers the endpoint far past her own budget, from the address Bob also uses.
  const annResults: Response[] = [];
  for (let i = 0; i < 40; i++) annResults.push(await resend(h, ann, SAME));
  assert.equal(count(annResults, 202), 5);
  assert.equal(count(annResults, 429), 35);
  // Bob still has his whole allowance. Ann's REFUSED attempts never reached the per-address counter, so the 35 extra requests did not use
  // up the address budget that Bob (and everyone else behind that address) shares.
  const bobResults: Response[] = [];
  for (let i = 0; i < 6; i++) bobResults.push(await resend(h, bob, SAME));
  assert.deepEqual(statuses(bobResults), [202, 202, 202, 202, 202, 429], "Bob gets exactly his own 5");
  // And from a different address Ann is still refused: her limit follows the account, not the address.
  assert.equal((await resend(h, ann, "203.0.113.77")).status, 429);
});

test("resend-verification is also limited per address, so many accounts behind one address cannot flood email", async () => {
  const h = instance({ resendVerification: { limit: 100, windowSec: 3600 }, resendVerificationAddress: { limit: 4, windowSec: 3600 } });
  const accounts = await Promise.all(["a", "b", "c", "d", "e"].map((n) => signUp(`${n}@example.test`, `198.51.100.${n.charCodeAt(0)}`)));
  const res: Response[] = [];
  for (const c of accounts) res.push(await resend(h, c, "203.0.113.5"));
  assert.deepEqual(statuses(res), [202, 202, 202, 202, 429], "the 5th request from the address is refused although it is a different account");
  assert.equal((await resend(h, accounts[4], "203.0.113.6")).status, 202, "a different address is unaffected");
  const forged = await resend(h, accounts[0], "198.51.100.77, 203.0.113.5");
  assert.equal(forged.status, 429, "a forged leading X-Forwarded-For entry does not open a fresh bucket");
});

// ---------- isolation from the shared password bucket ----------

test("verify-email and password change no longer share the password-reset bucket (in either direction)", async () => {
  const ann = await signUp("ann@example.test");
  // 1. Exhaust the reset bucket for this address.
  const h1 = instance({ password: { limit: 1, windowSec: 3600 } });
  assert.notEqual((await forgot(h1, "nobody@example.test")).status, 429);
  assert.equal((await forgot(h1, "nobody@example.test")).status, 429, "the reset limiter is spent for this address");
  assert.equal((await verify(h1, BOGUS_TOKEN)).status, 400, "verify-email is not affected");
  assert.equal((await change(h1, ann, PW)).status, 200, "nor is the customer's password change");
  // 2. Exhaust the verify-email bucket: reset is not affected.
  await t.db.rateLimitBucket.deleteMany();
  const h2 = instance({ verifyEmail: { limit: 1, windowSec: 3600 } });
  assert.equal((await verify(h2, BOGUS_TOKEN)).status, 400);
  assert.equal((await verify(h2, BOGUS_TOKEN)).status, 429);
  assert.equal((await forgot(h2, "nobody@example.test")).status, 202, "password reset is not affected by verify-email traffic");
});

test("an unauthenticated resend is refused with 401 before any counter is touched", async () => {
  const h = instance({ resendVerificationAddress: { limit: 1, windowSec: 3600 } });
  for (let i = 0; i < 5; i++) assert.equal((await h.resendVerification(post("/api/auth/resend-verification", { body: {} }))).status, 401);
  assert.equal(await t.db.rateLimitBucket.count(), 0, "anonymous requests cannot burn a customer's or an address's allowance");
});

// ---------- configuration ----------

test("RATE_LIMITS overrides each new limiter independently of the others", async () => {
  const ann = await signUp("ann@example.test");
  const overrides = {
    verifyEmail: { limit: 1, windowSec: 3600 },
    resendVerification: { limit: 1, windowSec: 3600 },
    resendVerificationAddress: { limit: 1, windowSec: 3600 },
    passwordChange: { limit: 1, windowSec: 3600 },
  } as const;
  const probes: Record<keyof typeof overrides, (h: Handlers, n: number) => Promise<Response>> = {
    verifyEmail: (h) => verify(h, BOGUS_TOKEN),
    resendVerification: (h, n) => resend(h, ann, `192.0.2.${n}`), // a new address each time: only the account limiter can fire
    resendVerificationAddress: async (h, n) => resend(h, await signUp(`user${++seq}-${n}@example.test`, `198.51.100.${100 + (seq % 100)}`), "192.0.2.250"), // a new account each time: only the address limiter can fire
    passwordChange: (h) => change(h, ann),
  };
  for (const target of Object.keys(overrides) as (keyof typeof overrides)[]) {
    await t.db.rateLimitBucket.deleteMany();
    const h = instance({ [target]: overrides[target] });
    const first = await probes[target](h, 1);
    const second = await probes[target](h, 2);
    assert.notEqual(first.status, 429, `${target}: the first request is allowed`);
    assert.equal(second.status, 429, `${target}: its own override (limit 1) applies`);
    for (const other of Object.keys(overrides) as (keyof typeof overrides)[]) {
      if (other === target) continue;
      // The other limiters keep their defaults (all comfortably above 2 requests), so two requests are never refused.
      await t.db.rateLimitBucket.deleteMany();
      const a = await probes[other](h, 3);
      const b = await probes[other](h, 4);
      assert.notEqual(a.status, 429, `${target} override must not affect ${other}`);
      assert.notEqual(b.status, 429, `${target} override must not affect ${other} (second request)`);
    }
  }
});

test("an invalid RATE_LIMITS entry is ignored for that limiter only, and never switches limiting off", async () => {
  const h = instance({ verifyEmail: { limit: 0, windowSec: 3600 }, resendVerification: { limit: 2, windowSec: 3600 } });
  const ann = await signUp("ann@example.test");
  const v: Response[] = [];
  for (let i = 0; i < 21; i++) v.push(await verify(h, BOGUS_TOKEN));
  assert.equal(count(v, 400), 20, "limit 0 is invalid, so the default of 20 applies");
  assert.equal(v[20].status, 429);
  assert.deepEqual(statuses([await resend(h, ann), await resend(h, ann), await resend(h, ann)]), [202, 202, 429], "the valid override beside it still applies");
});

test("the counters hold hashes only: no address, email, token or account id appears in them", async () => {
  const h = instance();
  const ann = await signUp("ann@example.test");
  await resend(h, ann, "203.0.113.5");
  await verify(h, BOGUS_TOKEN, "203.0.113.5");
  await change(h, ann);
  const rows = JSON.stringify(await t.db.rateLimitBucket.findMany());
  for (const secret of ["203.0.113.5", "ann@example.test", BOGUS_TOKEN, ann.cookie.split("=")[1]]) assert.equal(rows.includes(secret), false, `the bucket table must not contain ${secret.slice(0, 8)}…`);
  assert.ok((await t.db.rateLimitBucket.count()) >= 5);
});
