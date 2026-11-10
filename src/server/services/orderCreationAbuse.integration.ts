// First-order coupons and abuse of order creation, on real PostgreSQL (an isolated database from src/server/testing/testdb.ts) through the real
// handlers. Policy under test (docs/CHECKOUT.md, "First-order codes"):
//   - a customer with a paid order is not eligible for a first-order code;
//   - at most ONE live order per customer holds a first-order code, whichever eligible code it is;
//   - cancellation, expiry and failure release it; an idempotent retry never consumes it twice;
//   - order creation is rate limited per customer and per address, shares the coupon limiter when a code is sent, and answers a refused
//     code with one generic message (the quote keeps the specific reason).

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import type { Prisma } from "../db/prisma";
import { setLogSink } from "../logger";
import { cancelExpiredUnpaidOrders } from "../repositories/orderCancellation";
import { failStartedPayment } from "../repositories/payments";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

type Limits = Record<string, { limit: number; windowSec: number }>;
const shop = (limits?: Limits) => buildHandlers(testDeps(t.db, { env: limits ? { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify(limits) } : ENABLED_ENV }));
const admin = () => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
}
async function setup(keys = 6) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", Array.from({ length: keys }, (_, i) => `K1-KEY-${i + 1}`));
}
async function buyer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}
type Who = { id: string; as: string };
async function fillCart(who: Who, quantity = 1, h = shop()) {
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: "test-k1", quantity } }));
  assert.ok([200, 201].includes(add.status), `cart add: ${add.status}`);
}
const order = (who: Who, key: string, couponCode?: string, h = shop(), headers: Record<string, string> = {}) =>
  h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT, ...(couponCode ? { couponCode } : {}) }, headers: { "idempotency-key": key, ...headers } }));
const quote = (who: Who, couponCode?: string, h = shop()) => h.cartQuote(req("POST", "/api/cart/quote", { as: who.as, body: { countryCode: "XX", ...(couponCode ? { couponCode } : {}) } }));
const cancel = (who: Who, id: string) => shop().orderCancelPost(req("POST", `/api/orders/${id}/cancel`, { as: who.as, body: {} }), ctx({ id }));
async function createCoupon(body: Record<string, unknown>): Promise<string> {
  const res = await admin().couponPost(req("POST", "/api/admin/coupons", { body }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  return (await json(res)).data.id as string;
}
const first = (code: string, extra: Record<string, unknown> = {}) => createCoupon({ code, kind: "percent", percentBps: 500, firstOrderOnly: true, ...extra });
const reasonOf = async (r: Response) => JSON.parse((await json(r)).error.details[0]).reason as string;
const redemptions = (customerId?: string) => t.db.couponRedemption.count({ where: customerId ? { customerId } : {} });
const liveOrders = (customerId: string) => t.db.order.count({ where: { customerId, status: { notIn: ["failed", "cancelled"] } } });

// ---------- first-order eligibility ----------

test("REPRODUCTION: one customer cannot hold several live orders with a first-order code", async () => {
  await setup();
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);
  await fillCart(alice);
  const second = await order(alice, "order-key-0002", "WELCOME");
  assert.equal(second.status, 422, `a second discounted order was accepted (${second.status})`);
  assert.equal(await redemptions(alice.id), 1);
  assert.equal(await liveOrders(alice.id), 1, "the refused request left no order behind");
});

test("different first-order codes share the one allowance; other codes and plain orders are unaffected", async () => {
  await setup();
  await first("WELCOME");
  await first("HELLO");
  await createCoupon({ code: "SAVE5", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);

  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0002", "HELLO")).status, 422, "a different first-order code is the same allowance");
  assert.equal((await order(alice, "order-key-0003", "SAVE5")).status, 201, "an ordinary code is not a first-order code");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0004")).status, 201, "an unpaid first-order order does not block ordinary orders");
  assert.equal(await redemptions(alice.id), 2);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a customer with a paid (or refunded) order is not eligible; another customer is unaffected by someone else's order", async () => {
  await setup();
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  const bob = await buyer("bob@example.test");
  await fillCart(alice);
  const a = (await json(await order(alice, "order-key-0001"))).order;
  await t.db.order.update({ where: { id: a.id }, data: { paymentStatus: "refunded" } });
  await fillCart(alice);
  assert.equal(await reasonOf(await quote(alice, "WELCOME")), "first_order_only");
  assert.equal((await order(alice, "order-key-0002", "WELCOME")).status, 422);

  await fillCart(bob);
  assert.equal((await order(bob, "order-key-0001", "WELCOME")).status, 201);
});

test("quote and order agree: the quote names the reason, the order refuses the same basket", async () => {
  await setup();
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await quote(alice, "WELCOME")).status, 200);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);
  await fillCart(alice);
  const q = await quote(alice, "WELCOME");
  assert.equal(q.status, 422);
  assert.equal(await reasonOf(q), "first_order_in_use");
  assert.match((await json(q)).error.message, /waiting for payment/);
  assert.equal((await order(alice, "order-key-0002", "WELCOME")).status, 422);
});

// ---------- release: cancellation, expiry, failure ----------

test("cancellation, expiry and failure give the allowance back; a paid order does not", async () => {
  await setup();
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  const place = async (key: string) => {
    await fillCart(alice);
    const res = await order(alice, key, "WELCOME");
    assert.equal(res.status, 201, `${key}: ${res.status}`);
    return (await json(res)).order.id as string;
  };
  const refused = async () => {
    await fillCart(alice);
    assert.equal((await order(alice, `refused-${Math.random().toString(36).slice(2, 10)}`, "WELCOME")).status, 422);
  };

  const a = await place("order-key-0001"); // cancel
  assert.equal((await cancel(alice, a)).status, 200);
  const b = await place("order-key-0002"); // expiry
  assert.equal(await cancelExpiredUnpaidOrders(t.db, new Date(NOW.getTime() + 16 * 60_000)), 1);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: b } })).status, "cancelled");
  const c = await place("order-key-0003"); // failure: a payment is started, then the provider declines it (the real path releases the keys)
  const started = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId: c }, headers: { "idempotency-key": "pay-key-0003" } }));
  assert.equal(started.status, 201, JSON.stringify(await json(started)));
  assert.equal(await failStartedPayment(t.db, (await json(started)).payment.id, "declined", NOW), true);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: c } })).status, "failed");
  const d = await place("order-key-0004"); // finally held, then paid
  await refused();
  await t.db.order.update({ where: { id: d }, data: { status: "paid", paymentStatus: "paid" } });
  await refused();
  assert.equal(await t.db.couponRedemption.count({ where: { customerId: alice.id, order: { status: { notIn: ["failed", "cancelled"] } } } }), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

// ---------- idempotent retries ----------

test("an idempotent retry returns the same order and consumes nothing; so does a concurrent pair", async () => {
  await setup();
  await first("WELCOME");
  await first("HELLO");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const a = await order(alice, "order-key-0001", "WELCOME");
  assert.equal(a.status, 201);
  const id = (await json(a)).order.id;
  for (const code of ["WELCOME", "HELLO", undefined]) {
    const again = await order(alice, "order-key-0001", code);
    assert.equal(again.status, 200, "a replay, not a new order");
    assert.equal((await json(again)).order.id, id);
  }
  assert.equal(await redemptions(alice.id), 1);
  assert.equal(await t.db.order.count({ where: { customerId: alice.id } }), 1);

  const bob = await buyer("bob@example.test");
  await fillCart(bob);
  const pair = await Promise.all([order(bob, "order-key-0009", "WELCOME"), order(bob, "order-key-0009", "WELCOME")]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 201]);
  assert.equal(await redemptions(bob.id), 1);
  assert.equal(await t.db.order.count({ where: { customerId: bob.id } }), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

// ---------- concurrency ----------

test("concurrent orders from one customer with different first-order codes: exactly one holds a code", async () => {
  await setup();
  await first("WELCOME");
  await first("HELLO");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const results = await Promise.all([order(alice, "order-key-000a", "WELCOME"), order(alice, "order-key-000b", "HELLO"), order(alice, "order-key-000c", "WELCOME"), order(alice, "order-key-000d")]);
  assert.equal(await redemptions(alice.id), 1, `statuses ${results.map((r) => r.status).join(",")}`);
  assert.equal(await t.db.order.count({ where: { customerId: alice.id } }), 1, "one cart, one order (the cart lock serialises the rest)");

  // A new basket while the first order is held: concurrent attempts with either code are all refused.
  await fillCart(alice);
  const later = await Promise.all([order(alice, "order-key-000e", "WELCOME"), order(alice, "order-key-000f", "HELLO"), order(alice, "order-key-000g", "WELCOME")]);
  assert.ok(later.every((r) => r.status !== 201), `statuses ${later.map((r) => r.status).join(",")}`);
  assert.equal(await redemptions(alice.id), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("the customer-level lock serialises coupon orders itself, not only the cart row: an order waits while the lock is held", async () => {
  await setup();
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const { lockCustomerForCoupon } = (await import("../repositories/coupons")) as unknown as { lockCustomerForCoupon: (tx: unknown, customerId: string) => Promise<void> };
  assert.equal(typeof lockCustomerForCoupon, "function");
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const holder = t.db.$transaction(async (tx) => {
    await lockCustomerForCoupon(tx, alice.id);
    await held;
  }, { timeout: 30_000 });
  await sleep(300);
  let settled = false;
  const placing = order(alice, "order-key-0001", "WELCOME").then((r) => ((settled = true), r));
  await sleep(800);
  assert.equal(settled, false, "the order waits for the customer lock");
  assert.equal(await t.db.order.count({ where: { customerId: alice.id } }), 0);
  release();
  await holder;
  assert.equal((await placing).status, 201);
  assert.equal(await redemptions(alice.id), 1);
});

// ---------- the order path gives guessers nothing ----------

test("order creation answers every refused code with the same generic response; the quote keeps the specific reason", async () => {
  await setup();
  await createCoupon({ code: "OFF", kind: "percent", percentBps: 500, active: false });
  await createCoupon({ code: "GONE", kind: "percent", percentBps: 500, endsAt: new Date(NOW.getTime() - 60_000).toISOString() });
  await createCoupon({ code: "USEDUP", kind: "percent", percentBps: 500, maxRedemptions: 1 });
  await createCoupon({ code: "BIGMIN", kind: "percent", percentBps: 500, minSubtotalCents: 99_999_999 });
  const alice = await buyer("alice@example.test");
  const bob = await buyer("bob@example.test");
  await fillCart(bob);
  assert.equal((await order(bob, "order-key-0001", "USEDUP")).status, 201);

  await fillCart(alice);
  const bodies = new Set<string>();
  const specific = new Set<string>();
  for (const code of ["NOSUCHCODE", "OFF", "GONE", "USEDUP", "BIGMIN", "bad code!"]) {
    const res = await order(alice, "order-key-0002", code);
    assert.equal(res.status, 422, code);
    bodies.add(JSON.stringify(await json(res)));
    if (/^[A-Z]+$/.test(code)) specific.add(await reasonOf(await quote(alice, code)));
  }
  assert.equal(bodies.size, 1, `the order path distinguishes codes: ${[...bodies].join(" | ")}`);
  const body = JSON.parse([...bodies][0]);
  assert.equal(body.error.code, "coupon_invalid");
  assert.equal(body.error.details, undefined, "no reason detail");
  assert.ok(specific.size >= 4, "the quote still tells the customer why");
  assert.equal(await t.db.order.count({ where: { customerId: alice.id } }), 0);
});

// ---------- rate limiting ----------

test("REPRODUCTION: repeated order creation and cancelling cannot go on without limit (default per-customer limit)", async () => {
  await setup(3);
  const alice = await buyer("alice@example.test");
  let limited: Response | null = null;
  for (let i = 1; i <= 14 && !limited; i++) {
    await fillCart(alice);
    const res = await order(alice, `order-key-${String(i).padStart(4, "0")}`);
    if (res.status === 429) limited = res;
    else {
      assert.equal(res.status, 201, `attempt ${i}: ${res.status}`);
      assert.equal((await cancel(alice, (await json(res)).order.id)).status, 200);
    }
  }
  assert.ok(limited, "14 create-and-cancel cycles in a row were all accepted: order creation is not rate limited");
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal((await json(limited)).error.code, "rate_limited");
});

test("a rate-limited request reserves no stock, consumes no coupon and creates no order; the next customer is unaffected", async () => {
  await setup(4);
  await createCoupon({ code: "SAVE5", kind: "percent", percentBps: 500, maxRedemptions: 1 });
  const limits = { orderCreate: { limit: 2, windowSec: 600 } };
  const alice = await buyer("alice@example.test");
  const bob = await buyer("bob@example.test");
  // two attempts that pass every gate but fail on the basket spend the allowance
  for (const key of ["order-key-0001", "order-key-0002"]) assert.equal((await order(alice, key, undefined, shop(limits))).status, 422);
  await fillCart(alice);
  const heldBefore = await t.db.licenceInventory.count({ where: { status: "reserved" } });
  const res = await order(alice, "order-key-0003", "SAVE5", shop(limits));
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.equal(await t.db.order.count({ where: { customerId: alice.id } }), 0);
  assert.equal(await redemptions(), 0, "no coupon capacity consumed");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), heldBefore, "no key reserved");
  assert.equal((await t.db.cart.findFirstOrThrow({ where: { customerId: alice.id } })).status, "open", "the basket is untouched");

  await fillCart(bob);
  assert.equal((await order(bob, "order-key-0001", "SAVE5", shop(limits))).status, 201, "the limit is per customer");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("an address shared by many customers has its own, looser budget: the third customer behind one address waits, another address does not", async () => {
  await setup(6);
  const limits = { orderCreateAddress: { limit: 2, windowSec: 600 } };
  const behind = { "x-forwarded-for": "203.0.113.7" };
  const people = await Promise.all(["a", "b", "c", "d"].map((n) => buyer(`${n}@example.test`)));
  for (const p of people) await fillCart(p);
  assert.equal((await order(people[0], "order-key-0001", undefined, shop(limits), behind)).status, 201);
  assert.equal((await order(people[1], "order-key-0001", undefined, shop(limits), behind)).status, 201);
  assert.equal((await order(people[2], "order-key-0001", undefined, shop(limits), behind)).status, 429);
  assert.equal(await t.db.order.count({ where: { customerId: people[2].id } }), 0);
  assert.equal((await order(people[3], "order-key-0001", undefined, shop(limits), { "x-forwarded-for": "198.51.100.9" })).status, 201);
  // forging extra left-hand entries does not pick another bucket (the entry written by the trusted proxy counts)
  assert.equal((await order(people[2], "order-key-0001", undefined, shop(limits), { "x-forwarded-for": `1.2.3.4, ${behind["x-forwarded-for"]}` })).status, 429);
});

test("coupon guessing through order creation spends the same budget as the quote; orders without a code do not", async () => {
  await setup(6);
  const limits = { coupon: { limit: 3, windowSec: 600 } };
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await quote(alice, "GUESS1", shop(limits))).status, 422);
  assert.equal((await order(alice, "order-key-0001", "GUESS2", shop(limits))).status, 422);
  assert.equal((await order(alice, "order-key-0002", "GUESS3", shop(limits))).status, 422);
  assert.equal((await order(alice, "order-key-0003", "GUESS4", shop(limits))).status, 429, "four guesses in a window, however they were sent");
  assert.equal((await quote(alice, "GUESS5", shop(limits))).status, 429);
  assert.equal((await order(alice, "order-key-0004", undefined, shop(limits))).status, 201, "a plain order is not a guess");
});

test("legitimate checkout and retries are untouched at the default limits: place, retry, pay-ready, with and without a code", async () => {
  await setup(4);
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await quote(alice, "WELCOME")).status, 200);
  const placed = await order(alice, "order-key-0001", "WELCOME");
  assert.equal(placed.status, 201);
  const o = (await json(placed)).order;
  assert.equal(o.discountCents > 0, true);
  for (let i = 0; i < 3; i++) assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 200, "a retried request after a timeout");
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId: o.id }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  assert.equal((await json(pay)).payment.amountCents, o.totalCents, "the payment is for the discounted total");
});

// ---------- documented policy decision ----------

test("POLICY DECISION (documented, not enforced): paying a different order first does not withdraw a discount already granted", async () => {
  await setup(4);
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const discounted = (await json(await order(alice, "order-key-0001", "WELCOME"))).order;
  await fillCart(alice);
  const plain = (await json(await order(alice, "order-key-0002"))).order;
  await t.db.order.update({ where: { id: plain.id }, data: { status: "paid", paymentStatus: "paid" } }); // the customer paid the other order first
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId: discounted.id }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(pay.status, 201, "the already-granted discount can still be paid");
  assert.equal((await json(pay)).payment.amountCents, discounted.totalCents);
  // ... but nothing further: the customer now has a paid order, so no new first-order code order is accepted
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0003", "WELCOME")).status, 422);
});

// ---------- coupon settings are read under the lock ----------

/**
 * An administrator's edit that is still in flight when an order is placed. The edit locks the coupon row (as updateCoupon does) and changes
 * it, WITHOUT committing; the order starts, reads whatever it reads, and must then wait on the row lock; only then does the edit commit.
 * What the order decides must follow the committed edit, not what it read before waiting.
 */
async function orderRacingAdminEdit(couponId: string, edit: (tx: Prisma.TransactionClient) => Promise<unknown>, place: () => Promise<Response>): Promise<Response> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const lockedP = new Promise<void>((r) => (locked = r));
  const editing = t.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Coupon" WHERE id = ${couponId} FOR UPDATE`;
    await edit(tx);
    locked();
    await held;
  }, { timeout: 30_000 });
  await lockedP;
  let settled = false;
  const placing = place().then((r) => ((settled = true), r));
  await sleep(900);
  assert.equal(settled, false, "the order is waiting on the coupon row");
  release();
  await editing;
  return placing;
}
/** The refused customer left nothing behind: no order, no redemption, and the keys held in total are still `heldElsewhere` (other orders' own). */
const noTrace = async (who: Who, heldElsewhere = 0) => {
  assert.equal(await t.db.order.count({ where: { customerId: who.id } }), 0, "no order");
  assert.equal(await redemptions(who.id), 0, "no redemption");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), heldElsewhere, "no key held for the refused order");
};

test("REPRODUCTION: an admin deactivating a code while an order waits on it: the order is refused, nothing is left behind", async () => {
  await setup();
  const id = await createCoupon({ code: "SAVE5", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const res = await orderRacingAdminEdit(id, (tx) => tx.coupon.update({ where: { id }, data: { active: false } }), () => order(alice, "order-key-0001", "SAVE5"));
  assert.equal(res.status, 422, `the order used the stale, active coupon (${res.status})`);
  await noTrace(alice);
});

test("an admin changing the percentage, the limits or the window while an order waits: the order follows the committed values", async () => {
  await setup(8);
  // percentage (an unused code may change what it takes off)
  const pct = await createCoupon({ code: "PCT", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const priced = await orderRacingAdminEdit(pct, (tx) => tx.coupon.update({ where: { id: pct }, data: { percentBps: 1000 } }), () => order(alice, "order-key-0001", "PCT"));
  assert.equal(priced.status, 201);
  assert.equal((await json(priced)).order.discountCents, 1_000, "10% of 100.00, not the 5% read before the wait");

  // a total limit lowered to what has already been used
  const lim = await createCoupon({ code: "LIM", kind: "percent", percentBps: 500 });
  const bob = await buyer("bob@example.test");
  const carol = await buyer("carol@example.test");
  await fillCart(bob);
  assert.equal((await order(bob, "order-key-0001", "LIM")).status, 201);
  await fillCart(carol);
  const limited = await orderRacingAdminEdit(lim, (tx) => tx.coupon.update({ where: { id: lim }, data: { maxRedemptions: 1 } }), () => order(carol, "order-key-0001", "LIM"));
  assert.equal(limited.status, 422, "the lowered limit applies");
  await noTrace(carol, 2); // alice's and bob's own orders hold one key each

  // an end date that has now passed
  const dated = await createCoupon({ code: "DATED", kind: "percent", percentBps: 500 });
  const dave = await buyer("dave@example.test");
  await fillCart(dave);
  const expired = await orderRacingAdminEdit(dated, (tx) => tx.coupon.update({ where: { id: dated }, data: { endsAt: new Date(NOW.getTime() - 1000) } }), () => order(dave, "order-key-0001", "DATED"));
  assert.equal(expired.status, 422);
  await noTrace(dave, 2);
});

test("an admin turning 'first order only' on while an order waits: the customer's live first-order order now counts", async () => {
  await setup();
  await first("WELCOME");
  const later = await createCoupon({ code: "LATER", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);
  await fillCart(alice);
  const res = await orderRacingAdminEdit(later, (tx) => tx.coupon.update({ where: { id: later }, data: { firstOrderOnly: true } }), () => order(alice, "order-key-0002", "LATER"));
  assert.equal(res.status, 422, "LATER became a first-order code before the order decided");
  assert.equal(await redemptions(alice.id), 1);
});

test("a code deleted while an order waits on it is a clean refusal, not a server error; the order leaves nothing behind", async () => {
  await setup();
  const id = await createCoupon({ code: "TEMP", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const res = await orderRacingAdminEdit(id, (tx) => tx.coupon.delete({ where: { id } }), () => order(alice, "order-key-0001", "TEMP"));
  assert.equal(res.status, 422, `status ${res.status}`);
  assert.equal((await json(res)).error.code, "coupon_invalid");
  await noTrace(alice);
  assert.equal((await t.db.cart.findFirstOrThrow({ where: { customerId: alice.id } })).status, "open", "the basket is still open");
});

test("admin deletion locks the coupon row before it counts uses: a delete racing an order never leaves a half state", async () => {
  await setup();
  const id = await createCoupon({ code: "RACE", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  const del = () => admin().couponDelete(req("DELETE", `/api/admin/coupons/${id}`), ctx({ id }));
  const results = await Promise.all([order(alice, "order-key-0001", "RACE"), del()]);
  const ordered = results[0].status === 201;
  const deleted = results[1].status === 200;
  assert.notEqual(ordered && deleted, true, "an order with a redemption and a deleted code cannot both exist");
  for (const r of results) assert.ok(r.status < 500, `no server error: ${results.map((x) => x.status).join(",")}`);
  if (ordered) assert.equal(await t.db.coupon.count({ where: { id } }), 1);
  else assert.equal(await redemptions(alice.id), 0);
});

test("concurrent orders and admin edits on the same codes: no deadlock, no server error, limits hold", async () => {
  await setup(12);
  const a = await createCoupon({ code: "ALPHA", kind: "percent", percentBps: 500, maxRedemptions: 3 });
  const b = await createCoupon({ code: "BETA", kind: "percent", percentBps: 500, firstOrderOnly: true });
  const buyers = await Promise.all(Array.from({ length: 6 }, (_, i) => buyer(`b${i}@example.test`)));
  for (const p of buyers) await fillCart(p);
  const patch = (id: string, body: unknown) => admin().couponPatch(req("PATCH", `/api/admin/coupons/${id}`, { body }), ctx({ id }));
  const jobs: Promise<Response>[] = [];
  buyers.forEach((p, i) => jobs.push(order(p, `order-key-conc-${i}`, i % 2 ? "ALPHA" : "BETA")));
  for (let i = 0; i < 6; i++) jobs.push(patch(i % 2 ? a : b, { description: `edit ${i}` }));
  const results = await Promise.all(jobs);
  const bad = results.filter((r) => r.status >= 500);
  assert.equal(bad.length, 0, `statuses ${results.map((r) => r.status).join(",")}`);
  assert.ok((await t.db.couponRedemption.count({ where: { couponId: a } })) <= 3, "the limit of ALPHA held");
  assert.equal(await t.db.couponRedemption.count({ where: { couponId: b } }), 3, "each BETA buyer holds one allowance (three different customers)");
  assert.deepEqual(await inventoryViolations(t), []);
});

// ---------- a first-order discount keeps its classification when the coupon is edited later ----------

test("REPRODUCTION: turning 'first order only' off after a discounted order does not free the customer's allowance", async () => {
  await setup();
  const welcome = await first("WELCOME");
  await first("HELLO");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);
  const patch = await admin().couponPatch(req("PATCH", `/api/admin/coupons/${welcome}`, { body: { firstOrderOnly: false } }), ctx({ id: welcome }));
  assert.equal(patch.status, 200);
  await fillCart(alice);
  assert.equal(await reasonOf(await quote(alice, "HELLO")), "first_order_in_use", "the live order still holds a first-order discount");
  assert.equal((await order(alice, "order-key-0002", "HELLO")).status, 422);
  assert.equal(await redemptions(alice.id), 1);
});

test("turning the flag ON later does not reclassify earlier orders that used the code as an ordinary one", async () => {
  await setup();
  const save = await createCoupon({ code: "SAVE5", kind: "percent", percentBps: 500 });
  await first("WELCOME");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "SAVE5")).status, 201);
  assert.equal((await admin().couponPatch(req("PATCH", `/api/admin/coupons/${save}`, { body: { firstOrderOnly: true } }), ctx({ id: save }))).status, 200);
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0002", "WELCOME")).status, 201, "that order was not a first-order discount when it was placed");
});

test("each redemption records whether its code was a first-order code at that moment", async () => {
  await setup();
  await first("WELCOME");
  await createCoupon({ code: "SAVE5", kind: "percent", percentBps: 500 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0002", "SAVE5")).status, 201);
  const rows = await t.sql(`SELECT code, "firstOrderSnapshot" FROM "CouponRedemption" ORDER BY code`);
  assert.deepEqual(rows.rows.map((r: { code: string; firstOrderSnapshot: boolean | null }) => [r.code, r.firstOrderSnapshot]), [["SAVE5", false], ["WELCOME", true]]);
});

test("LEGACY rows (recorded before the snapshot existed, value NULL) are classified by the coupon's CURRENT flag: stated ambiguity, not an invented history", async () => {
  await setup();
  const welcome = await first("WELCOME");
  await first("HELLO");
  const alice = await buyer("alice@example.test");
  await fillCart(alice);
  assert.equal((await order(alice, "order-key-0001", "WELCOME")).status, 201);
  await t.sql(`UPDATE "CouponRedemption" SET "firstOrderSnapshot" = NULL`); // what a row from before the column looks like
  await fillCart(alice);
  assert.equal(await reasonOf(await quote(alice, "HELLO")), "first_order_in_use", "flag still on: the unknown row counts, exactly as before the column existed");
  await admin().couponPatch(req("PATCH", `/api/admin/coupons/${welcome}`, { body: { firstOrderOnly: false } }), ctx({ id: welcome }));
  assert.equal((await quote(alice, "HELLO")).status, 200, "flag off: an unknown row cannot be proven to be a first-order discount, so it no longer counts");
});
