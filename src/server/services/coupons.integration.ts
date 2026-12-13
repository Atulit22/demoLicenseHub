// Discount codes on real PostgreSQL through the real handlers: admin creation and permissions, quote and order agree, a discounted order
// pays and fulfils for the discounted amount, usage limits hold under concurrent checkouts, and failed/cancelled orders release their use.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, SITE, testDeps } from "../testing/fixtures";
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
  await t.db.adminUser.create({ data: { id: "test-staff", email: "staff@example.test", name: "Test Staff", role: "admin", status: "active", passwordHash: "x" } });
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = (id = "test-admin", role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id, role } }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
}
async function buyer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}
async function fillCart(who: { as: string }, publicId: string, quantity: number) {
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: publicId, quantity } }));
  assert.ok([200, 201].includes(add.status));
}
const order = (who: { as: string }, key: string, couponCode?: string) =>
  shop().ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT, ...(couponCode ? { couponCode } : {}) }, headers: { "idempotency-key": key } }));
const quote = (who: { as: string }, couponCode?: string) => shop().cartQuote(req("POST", "/api/cart/quote", { as: who.as, body: { countryCode: "XX", ...(couponCode ? { couponCode } : {}) } }));
async function createCoupon(body: Record<string, unknown>, a = admin()) {
  return a.couponPost(req("POST", "/api/admin/coupons", { body }));
}
async function setup(keys = 3) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", Array.from({ length: keys }, (_, i) => `K1-KEY-${i + 1}`));
}

test("administration: a super administrator creates a code (stored upper case, audited); an admin can read but not create; bad shapes are refused", async () => {
  const res = await createCoupon({ code: "spring10", kind: "percent", percentBps: 1000 });
  assert.equal(res.status, 201);
  const row = await t.db.coupon.findFirstOrThrow();
  assert.equal(row.code, "SPRING10");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "coupon.create", entityId: row.id } }), 1);

  const staff = admin("test-staff", "admin");
  assert.equal((await staff.coupons(req("GET", "/api/admin/coupons"))).status, 200);
  assert.equal((await createCoupon({ code: "STAFF", kind: "percent", percentBps: 500 }, staff)).status, 403);
  assert.equal((await staff.couponPatch(req("PATCH", `/api/admin/coupons/${row.id}`, { body: { active: false } }), ctx({ id: row.id }))).status, 403);

  for (const bad of [
    { code: "X", kind: "percent", percentBps: 1000 }, // too short
    { code: "BIG", kind: "percent", percentBps: 9500 }, // over 90%
    { code: "MIX", kind: "percent", percentBps: 1000, amountCents: 500, currency: "EUR" },
    { code: "FIX", kind: "fixed", amountCents: 500 }, // no currency
    { code: "WIN", kind: "percent", percentBps: 1000, startsAt: "2030-02-01T00:00:00Z", endsAt: "2030-01-01T00:00:00Z" },
  ]) assert.equal((await createCoupon(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await createCoupon({ code: "SPRING10", kind: "percent", percentBps: 500 })).status, 409, "duplicate code");
  assert.equal(await t.db.coupon.count(), 1);
});

test("the quote and the order agree on a discounted total, the redemption is recorded, and the payment is for the discounted amount", async () => {
  await setup();
  await createCoupon({ code: "TENOFF", kind: "percent", percentBps: 1000 });
  const alice = await buyer("alice@example.test");
  await fillCart(alice, "test-k1", 2);

  const q = (await json(await quote(alice, "tenoff"))).quote;
  assert.deepEqual([q.subtotalCents, q.discountCents, q.taxCents, q.totalCents, q.couponCode], [20_000, 2_000, 4_500, 22_500, "TENOFF"]);

  const res = await order(alice, "order-key-0001", "tenoff");
  assert.equal(res.status, 201);
  const o = (await json(res)).order;
  assert.deepEqual([o.subtotalCents, o.discountCents, o.taxCents, o.totalCents, o.couponCode], [20_000, 2_000, 4_500, 22_500, "TENOFF"]);
  const red = await t.db.couponRedemption.findFirstOrThrow();
  assert.deepEqual([red.orderId, red.discountCents, red.code], [o.id, 2_000, "TENOFF"]);

  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId: o.id }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  assert.equal((await json(pay)).payment.amountCents, 22_500);
  const providerPaymentId = new URL((await json(pay)).redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"], "paid, waiting for staff: payment never delivers");
  assert.equal((await staffFulfil(t.db, o.id)).ok, true);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).fulfilmentStatus, "fulfilled");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("refusals are specific and leave nothing behind: unknown, inactive, expired, below minimum, out of scope", async () => {
  await setup();
  const otherPublisher = await t.db.publisher.create({ data: { slug: "other-pub", name: "Other Publisher" } });
  await createCoupon({ code: "OFF", kind: "percent", percentBps: 1000, active: false });
  await createCoupon({ code: "OLD", kind: "percent", percentBps: 1000, endsAt: "2020-01-01T00:00:00Z" });
  await createCoupon({ code: "MIN", kind: "fixed", amountCents: 500, currency: "EUR", minSubtotalCents: 1_000_000 });
  await createCoupon({ code: "SCOPE", kind: "percent", percentBps: 1000, publisherId: otherPublisher.id });
  const alice = await buyer("alice@example.test");
  await fillCart(alice, "test-k1", 1);
  for (const [code, reason] of [["NOPE", "not_found"], ["OFF", "inactive"], ["OLD", "expired"], ["MIN", "min_subtotal"], ["SCOPE", "not_eligible"]]) {
    const q = await quote(alice, code);
    assert.equal(q.status, 422, code);
    const body = await json(q);
    assert.equal(body.error.code, "coupon_invalid");
    assert.match(body.error.message, /code/i);
    assert.equal(JSON.parse(body.error.details[0]).reason, reason, code);
    const o = await order(alice, `order-key-${code}-01`, code);
    assert.equal(o.status, 422);
  }
  assert.equal(await t.db.order.count(), 0, "no order was created");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 0, "and no key was held");
});

test("a code limited to 2 uses: 6 buyers check out at the same moment, exactly 2 orders get the discount, the rest are refused cleanly", async () => {
  await setup(6);
  await createCoupon({ code: "TWOUSES", kind: "fixed", amountCents: 1_000, currency: "EUR", maxRedemptions: 2 });
  const buyers = await Promise.all(Array.from({ length: 6 }, (_, i) => buyer(`buyer${i}@example.test`)));
  for (const b of buyers) await fillCart(b, "test-k1", 1);
  const results = await Promise.all(buyers.map((b, i) => order(b, `order-key-race-${i}`, "TWOUSES")));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 201, 422, 422, 422, 422]);
  // The order endpoint refuses with one generic message and no reason (it must not tell a code guesser why); the quote explains.
  for (const r of results.filter((x) => x.status === 422)) {
    const body = await json(r);
    assert.equal(body.error.code, "coupon_invalid");
    assert.equal(body.error.details, undefined);
  }
  assert.equal(await t.db.couponRedemption.count(), 2);
  assert.equal(await t.db.order.count({ where: { discountCents: 1_000 } }), 2);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a cancelled order gives its use back; per-customer and first-order limits are enforced", async () => {
  await setup(4);
  await createCoupon({ code: "ONCE", kind: "percent", percentBps: 500, maxPerCustomer: 1 });
  await createCoupon({ code: "WELCOME", kind: "percent", percentBps: 500, firstOrderOnly: true });
  const alice = await buyer("alice@example.test");
  await fillCart(alice, "test-k1", 1);
  const first = await json(await order(alice, "order-key-0001", "ONCE"));
  await fillCart(alice, "test-k1", 1);
  assert.equal(JSON.parse((await json(await quote(alice, "ONCE"))).error.details[0]).reason, "customer_limit");

  // cancelling the unpaid order releases the use
  const cancel = await shop().orderCancelPost(req("POST", `/api/orders/${first.order.id}/cancel`, { as: alice.as, body: {} }), ctx({ id: first.order.id }));
  assert.equal(cancel.status, 200);
  assert.equal((await quote(alice, "ONCE")).status, 200);

  // once the customer has a paid order, a first-order code is refused
  assert.equal((await quote(alice, "WELCOME")).status, 200);
  await t.db.order.update({ where: { id: first.order.id }, data: { paymentStatus: "paid" } });
  assert.equal(JSON.parse((await json(await quote(alice, "WELCOME"))).error.details[0]).reason, "first_order_only");
});

test("a used code keeps what it took off: kind and amount cannot change and it cannot be deleted, but it can be deactivated", async () => {
  await setup();
  const id = (await json(await createCoupon({ code: "USED", kind: "percent", percentBps: 1000 }))).data.id as string;
  const alice = await buyer("alice@example.test");
  await fillCart(alice, "test-k1", 1);
  assert.equal((await order(alice, "order-key-0001", "USED")).status, 201);
  const patch = (body: unknown) => admin().couponPatch(req("PATCH", `/api/admin/coupons/${id}`, { body }), ctx({ id }));
  assert.equal((await patch({ percentBps: 5000 })).status, 409);
  assert.equal((await admin().couponDelete(req("DELETE", `/api/admin/coupons/${id}`), ctx({ id }))).status, 409);
  assert.equal((await patch({ active: false })).status, 200);
  assert.equal((await t.db.coupon.findUniqueOrThrow({ where: { id } })).active, false);
  const detail = await json(await admin().couponGet(req("GET", `/api/admin/coupons/${id}`), ctx({ id })));
  assert.equal(detail.data.uses, 1);
  assert.equal(detail.data.recent.length, 1);
});
