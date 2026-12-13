// Order cancellation (customer and administrator) against real PostgreSQL through the real handlers. Keys are synthetic strings.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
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
  await t.db.adminUser.create({ data: { id: "plain-admin", email: "plain@example.test", name: "Plain", role: "admin", status: "active", passwordHash: "x" } });
});

const admin = (id = "test-admin", role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id, role } }) as never);
const shop = () => buildHandlers(testDeps(t.db, {}));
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
async function placeOrder(who: { as: string }, publicId: string, quantity: number, key: string) {
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: publicId, quantity } }));
  assert.ok([200, 201].includes(add.status));
  const res = await h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": key } }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  return (await json(res)).order.id as string;
}
const cancelAsCustomer = (who: { as: string }, orderId: string, body: unknown = {}) => shop().orderCancelPost(req("POST", `/api/orders/${orderId}/cancel`, { as: who.as, body }), ctx({ id: orderId }));
const cancelAsAdmin = (orderId: string, body: unknown = { confirm: true, reason: "Customer asked by phone" }, a = admin()) => a.orderCancelPost(req("POST", `/api/admin/orders/${orderId}/cancel`, { body }), ctx({ id: orderId }));
const keyStates = async () => Object.fromEntries((await t.db.licenceInventory.groupBy({ by: ["status"], _count: true })).map((g) => [g.status, g._count]));
async function setup(n = 2) {
  await createVariant(t.db, { key: "c1", sku: "C1-SKU" });
  await importKeys("C1-SKU", Array.from({ length: n }, (_, i) => `C1-KEY-${i + 1}`));
  const alice = await buyer("alice@example.test");
  const orderId = await placeOrder(alice, "test-c1", n, "order-key-0001");
  return { alice, orderId };
}
async function startPayment(who: { as: string }, orderId: string, key = "pay-key-0001") {
  const res = await shop().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId }, headers: { "idempotency-key": key } }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  return t.db.payment.findFirstOrThrow({ where: { orderId } });
}

test("a customer cancels their own unpaid order: status, event and reserved keys", async () => {
  const { alice, orderId } = await setup();
  assert.deepEqual(await keyStates(), { reserved: 2 });
  const res = await cancelAsCustomer(alice, orderId, { reason: "changed my mind" });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.deepEqual([body.order.status, body.already], ["cancelled", false]);
  assert.deepEqual(await keyStates(), { available: 2 });
  const events = await t.db.orderStatusEvent.findMany({ where: { orderId, toStatus: "cancelled" } });
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].actor, events[0].reason], [`customer:${alice.id}`, "changed my mind"]);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "reservation_released" } }), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("cancelling twice is idempotent: one event, keys released once", async () => {
  const { alice, orderId } = await setup();
  assert.equal((await cancelAsCustomer(alice, orderId)).status, 200);
  const again = await cancelAsCustomer(alice, orderId);
  assert.equal(again.status, 200);
  assert.equal((await json(again)).already, true);
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId, toStatus: "cancelled" } }), 1);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "reservation_released" } }), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("concurrent cancellations: exactly one wins, the rest see already-cancelled, keys released once", async () => {
  const { alice, orderId } = await setup(3);
  const results = await Promise.all([cancelAsCustomer(alice, orderId), cancelAsCustomer(alice, orderId), cancelAsAdmin(orderId), cancelAsCustomer(alice, orderId), cancelAsAdmin(orderId)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200, 200]);
  const bodies = await Promise.all(results.map(json));
  const already = bodies.map((b) => b.data?.already ?? b.already);
  assert.equal(already.filter((a) => a === false).length, 1);
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId, toStatus: "cancelled" } }), 1);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "reservation_released" } }), 1);
  assert.deepEqual(await keyStates(), { available: 3 });
  assert.ok((await t.db.adminAuditLog.count({ where: { action: "order.cancel" } })) <= 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a customer cannot cancel someone else's order (404, nothing changes); anonymous gets 401", async () => {
  const { orderId } = await setup();
  const mallory = await buyer("mallory@example.test");
  assert.equal((await cancelAsCustomer(mallory, orderId)).status, 404);
  assert.equal((await shop().orderCancelPost(req("POST", `/api/orders/${orderId}/cancel`, { as: "none", body: {} }), ctx({ id: orderId }))).status, 401);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "pending");
  assert.deepEqual(await keyStates(), { reserved: 2 });
});

test("a cancel is refused while a payment is in progress, and after payment (the refund path applies)", async () => {
  const { alice, orderId } = await setup();
  const p = await startPayment(alice, orderId);
  const inProgress = await cancelAsCustomer(alice, orderId);
  assert.equal(inProgress.status, 409);
  assert.equal((await json(inProgress)).error.code, "not_cancellable");
  assert.equal((await cancelAsAdmin(orderId)).status, 409);

  await t.db.payment.update({ where: { id: p.id }, data: { providerPaymentId: "fake_pay_1" } });
  const signed = fake.signEvent({ type: "payment.paid", providerPaymentId: "fake_pay_1", amountCents: p.amountCents, currency: p.currency });
  const wh = await shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
  assert.equal(wh.status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "paid");

  const paid = await cancelAsCustomer(alice, orderId);
  assert.equal(paid.status, 409);
  assert.match((await json(paid)).error.message, /paid/);
  assert.equal((await cancelAsAdmin(orderId)).status, 409);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "paid");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "order.cancel" } }), 0);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("an administrator cancels: audited with actor and reason; confirmation enforced; repeat is harmless", async () => {
  const { orderId } = await setup();
  assert.equal((await cancelAsAdmin(orderId, { reason: "no confirm" })).status, 400);
  assert.equal((await cancelAsAdmin(orderId, { confirm: true })).status, 400);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "pending");

  const res = await cancelAsAdmin(orderId, { confirm: true, reason: "Customer asked by phone" }, admin("plain-admin", "admin"));
  assert.equal(res.status, 200);
  assert.deepEqual(await keyStates(), { available: 2 });
  const audit = await t.db.adminAuditLog.findFirstOrThrow({ where: { action: "order.cancel" } });
  assert.deepEqual([audit.adminId, audit.entityType, audit.entityId], ["plain-admin", "Order", orderId]);
  assert.equal((audit.metadata as { reason: string }).reason, "Customer asked by phone");
  assert.equal((await t.db.orderStatusEvent.findFirstOrThrow({ where: { orderId, toStatus: "cancelled" } })).actor, "admin:plain-admin");
  assert.equal((await cancelAsAdmin(orderId)).status, 200);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "order.cancel" } }), 1);
  assert.equal((await cancelAsAdmin("nope-nope-nope-1")).status, 404);
});

test("a customer session cannot use the admin endpoint; a cancelled order cannot be paid; the client cannot send state", async () => {
  const { alice, orderId } = await setup();
  const viaAdmin = await admin().orderCancelPost(req("POST", `/api/admin/orders/${orderId}/cancel`, { as: alice.as, body: { confirm: true, reason: "sneaky" } }), ctx({ id: orderId }));
  assert.equal(viaAdmin.status, 403);
  assert.equal((await cancelAsCustomer(alice, orderId, { status: "pending" })).status, 400);
  assert.equal((await cancelAsCustomer(alice, orderId)).status, 200);
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId }, headers: { "idempotency-key": "pay-key-0002" } }));
  assert.ok(pay.status >= 400);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "cancelled");
  assert.equal(await t.db.payment.count({ where: { orderId } }), 0);
});

test("cancelling releases stock so another buyer can take it; the endpoint is rate limited", async () => {
  const { alice, orderId } = await setup(1);
  const bob = await buyer("bob@example.test");
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: bob.as, body: {} }));
  const taken = await h.cartItemsPost(req("POST", "/api/cart/items", { as: bob.as, body: { variantId: "test-c1", quantity: 1 } }));
  const takenBody = await json(taken);
  void takenBody;
  assert.equal((await cancelAsCustomer(alice, orderId)).status, 200);
  assert.ok(await placeOrder(bob, "test-c1", 1, "order-key-bob1"));
  assert.deepEqual(await keyStates(), { reserved: 1 });
  for (let i = 0; i < 12; i++) await cancelAsCustomer(alice, orderId);
  assert.equal((await cancelAsCustomer(alice, orderId)).status, 429);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("an order already in fulfilment is refused by the fulfilment guard", async () => {
  const { alice, orderId } = await setup();
  await t.db.order.update({ where: { id: orderId }, data: { fulfilmentStatus: "processing" } });
  const res = await cancelAsCustomer(alice, orderId);
  assert.equal(res.status, 409);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "pending");
});

test("cancellation racing payment start: exactly one wins, and the order, payment and keys always agree", async () => {
  for (let round = 0; round < 6; round++) {
    await t.reset();
    await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
    const { alice, orderId } = await setup(2);
    const [cancel, pay] = await Promise.all([
      cancelAsCustomer(alice, orderId),
      shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId }, headers: { "idempotency-key": `race-pay-${round}-aaaa` } })),
    ]);
    const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
    const payments = await t.db.payment.findMany({ where: { orderId } });
    if (order.status === "cancelled") {
      // cancellation won: no payment exists, the payment start was refused, every key is back in the pool
      assert.deepEqual([cancel.status, payments.length, pay.status >= 400], [200, 0, true], `round ${round}`);
      assert.deepEqual(await keyStates(), { available: 2 }, `round ${round}`);
    } else {
      // payment won: the order is awaiting payment, the cancel was refused, the keys are still held for the payer
      assert.deepEqual([order.status, order.paymentStatus, cancel.status, pay.status, payments.length], ["payment_pending", "pending", 409, 201, 1], `round ${round}`);
      assert.deepEqual(await keyStates(), { reserved: 2 }, `round ${round}`);
    }
    assert.deepEqual(await inventoryViolations(t), [], `round ${round}`);
  }
});

test("cancellation racing the 'paid' webhook of an in-flight payment: the payment is never lost", async () => {
  const { alice, orderId } = await setup(1);
  const p = await startPayment(alice, orderId);
  const signed = fake.signEvent({ id: "evt-race-paid", type: "payment.paid", providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency });
  const [cancel, hook] = await Promise.all([cancelAsCustomer(alice, orderId), shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }))]);
  assert.equal(cancel.status, 409); // a payment was in progress, so cancelling was never allowed
  assert.equal(hook.status, 200);
  const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([order.status, order.paymentStatus], ["paid", "paid"]);
  assert.deepEqual(await keyStates(), { reserved: 1 }, "paid: the key stays held for the order, not assigned");
  assert.deepEqual(await inventoryViolations(t), []);
});
