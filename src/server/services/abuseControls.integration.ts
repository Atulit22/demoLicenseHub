// Abuse controls from the final delivery audit, driven through the REAL route handlers against a real PostgreSQL:
//   S10 / A4  creating anonymous carts is limited per client address (only a NEW anonymous cart is counted)
//   S3        the registration honeypot refuses a form-filling bot and never creates an account
//   A2        a cross-site browser request to a real API route is refused before anything runs

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_LIMITS } from "../rateLimit";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ENABLED_ENV, NOW, realAuthDeps, SITE, testDeps } from "../testing/fixtures";
import { buildAuthHandlers } from "./authHandlers";
import { buildHandlers } from "./handlers";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => {});
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
});

const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (path: string, o: { body?: unknown; ip?: string; headers?: Record<string, string> } = {}) =>
  new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { origin: SITE, "x-forwarded-for": o.ip ?? "203.0.113.5", "content-type": "application/json", ...o.headers },
    body: JSON.stringify(o.body ?? {}),
  });

// ---------- S10 / A4: anonymous cart creation ----------

const shop = (limits?: Record<string, { limit: number; windowSec: number }>) =>
  buildHandlers(testDeps(t.db, { env: { ...ENABLED_ENV, ...(limits ? { RATE_LIMITS: JSON.stringify(limits) } : {}) } }));
const openCart = (h: ReturnType<typeof shop>, ip: string, headers: Record<string, string> = {}) => h.cartCreate(post("/api/cart", { ip, headers: { "x-test-session": "none", ...headers } }));

test("the default for creating anonymous carts is 100 per 10 minutes per address", () => {
  assert.deepEqual(DEFAULT_LIMITS.cartCreate, { limit: 100, windowSec: 600 });
});

test("an address can open only the configured number of anonymous carts; the next is 429 with Retry-After, another address is unaffected", async () => {
  const h = shop({ cartCreate: { limit: 3, windowSec: 600 } });
  for (let i = 0; i < 3; i++) assert.equal((await openCart(h, "198.51.100.1")).status, 201, `cart ${i + 1}`);
  const refused = await openCart(h, "198.51.100.1");
  assert.equal(refused.status, 429);
  assert.equal((await json(refused)).error.code, "rate_limited");
  assert.ok(Number(refused.headers.get("retry-after")) >= 1);
  assert.equal(await t.db.cart.count(), 3, "the refused call created no cart row");
  assert.equal((await openCart(h, "198.51.100.2")).status, 201, "a different address has its own allowance");
});

test("a caller who already owns a cart, or is signed in, is not counted against the limit", async () => {
  const h = shop({ cartCreate: { limit: 1, windowSec: 600 } });
  const first = await openCart(h, "198.51.100.9");
  assert.equal(first.status, 201);
  const token = (await json(first)).token as string;
  assert.ok(token);
  // The anonymous visitor comes back with their cart token: that is not a new cart, so it is not counted (and the budget of 1 is already spent).
  for (let i = 0; i < 3; i++) assert.equal((await openCart(h, "198.51.100.9", { "x-cart-token": token })).status, 200, `return visit ${i + 1}`);
  // A different anonymous caller from the same address is refused: the allowance really is spent.
  assert.equal((await openCart(h, "198.51.100.9")).status, 429);
});

// ---------- S3: honeypot ----------

const auth = () => buildAuthHandlers(realAuthDeps(t.db, { env: { ...ENABLED_ENV, COMMERCE_ENABLED: "false" }, now: () => NOW }));
const registration = { email: "person@example.test", name: "Real Person", password: "correct horse battery staple" };

test("registration works with the honeypot empty or absent", async () => {
  assert.equal((await auth().register(post("/api/auth/register", { body: { ...registration, website: "" }, ip: "192.0.2.10" }))).status, 201);
  assert.equal((await auth().register(post("/api/auth/register", { body: { ...registration, email: "second@example.test" }, ip: "192.0.2.11" }))).status, 201);
  assert.equal(await t.db.customer.count(), 2);
});

test("a filled honeypot is refused like any invalid body, creates no account and issues no session", async () => {
  for (const website of ["http://spam.example", "x", " ", 1, true, ["a"]]) {
    const res = await auth().register(post("/api/auth/register", { body: { ...registration, website }, ip: "192.0.2.20" }));
    assert.equal(res.status, 400, JSON.stringify(website));
    assert.equal((await json(res)).error.code, "invalid_request");
    assert.equal(res.headers.getSetCookie().length, 0, "no cookie");
  }
  assert.equal(await t.db.customer.count(), 0);
  assert.equal(await t.db.authSession.count(), 0);
});

test("the honeypot is the only extra field registration accepts: any other unknown field is still refused", async () => {
  const res = await auth().register(post("/api/auth/register", { body: { ...registration, role: "admin" }, ip: "192.0.2.30" }));
  assert.equal(res.status, 400);
  assert.equal(await t.db.customer.count(), 0);
});

// ---------- A2: cross-site requests ----------

test("a real API route refuses a cross-site browser request, for a read and for a write, before touching the database", async () => {
  const h = shop();
  const read = await h.cartGet(new Request(`${SITE}/api/cart`, { headers: { "sec-fetch-site": "cross-site", "x-test-session": "none" } }));
  assert.equal(read.status, 403);
  assert.equal((await json(read)).error.code, "cross_site_not_allowed");
  const write = await openCart(h, "198.51.100.50", { "sec-fetch-site": "cross-site" });
  assert.equal(write.status, 403);
  assert.equal(await t.db.cart.count(), 0);
  assert.equal((await openCart(h, "198.51.100.50", { "sec-fetch-site": "same-origin" })).status, 201, "the same call from the site itself works");
});
