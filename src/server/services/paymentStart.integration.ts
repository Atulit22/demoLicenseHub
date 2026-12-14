// Payment-start boundary: ORDER WITH RESERVED LICENCE -> PAYMENT START -> VALIDATED RESERVATION -> PAYMENT CREATED.
// Starting a payment must re-check, under locks, that the order still holds its keys, and extend the hold for the payment window
// in the same transaction that records the payment. Real PostgreSQL, real handlers, fake payment provider, synthetic keys.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PAYMENT_HOLD_MARGIN_MS } from "../commerce/config";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { parseTaxConfig } from "../commerce/tax";
import { orderability } from "../commerce/variant";
import { addCartItem, getOrCreateCart } from "../repositories/carts";
import { getVariantsByIds } from "../repositories/products";
import { releaseExpiredReservations, stockLicenceKey } from "../repositories/licences";
import { createOrderFromCart, transitionStoredOrder } from "../repositories/orders";
import { settleProviderEvent, startPayment } from "../repositories/payments";
import { PAYMENT_HOLD_MS, RESERVATION_TTL_MS } from "../repositories/reservations";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, TEST_KEY, testDeps, type TestVariant, staffFulfil } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
const TAX = parseTaxConfig(ENABLED_ENV.TAX_RULES_JSON);
const MIN = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MIN);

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

// ---------- helpers ----------

let seq = 0;
async function product(keys: number, o: { priceCents?: number } = {}): Promise<TestVariant> {
  const n = ++seq;
  const v = await createVariant(t.db, { key: `ps${n}`, priceCents: o.priceCents ?? 10_000 });
  for (let i = 1; i <= keys; i++) await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: `TEST-PS${n}-KEY-${i}` }, TEST_KEY);
  return v;
}
async function buyer() {
  return createCustomer(t.db, `ps-buyer-${++seq}@example.test`);
}
/** Cart -> order through the real repositories; the keys are reserved by order creation, as in production. */
async function place(customerId: string, lines: [TestVariant, number][], now: Date = NOW) {
  await getOrCreateCart(t.db, { customerId }, now);
  for (const [v, quantity] of lines) await addCartItem(t.db, { customerId }, v.publicId, quantity, { commerceEnabled: true, now });
  const r = await createOrderFromCart(t.db, { customerId, idempotencyKey: `order-key-${++seq}-0001`, billingAddress: ADDRESS, taxConfig: TAX, commerceEnabled: true, now });
  assert.ok(r.ok, JSON.stringify(r));
  return r.order;
}
const pay = (customerId: string, orderId: string, now: Date = NOW, key = "pay-key-0001", holdMs?: number) =>
  startPayment(t.db, { customerId, orderId, idempotencyKey: key, provider: "fake", now, ...(holdMs ? { holdMs } : {}) });
const keysOf = (orderId: string) => t.db.licenceInventory.findMany({ where: { reservedForOrderItem: { orderId } }, orderBy: { id: "asc" } });
const snapshot = async () => ({
  keys: (await t.db.licenceInventory.findMany({ orderBy: { id: "asc" }, select: { id: true, status: true, reservedUntil: true, reservedForOrderItemId: true } })).map((k) => JSON.stringify(k)),
  orders: (await t.db.order.findMany({ orderBy: { id: "asc" }, select: { id: true, status: true, paymentStatus: true, fulfilmentStatus: true } })).map((o) => JSON.stringify(o)),
  payments: await t.db.payment.count(),
  events: await t.db.orderStatusEvent.count(),
});
const refused = (r: Awaited<ReturnType<typeof pay>>) => (r.ok ? null : r.code);
const noViolations = async (label: string) => assert.deepEqual(await inventoryViolations(t), [], `invariants after: ${label}`);

const shop = (now: Date = NOW, env: Record<string, string | undefined> = ENABLED_ENV) => buildHandlers(testDeps(t.db, { now, env }));
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const post = (who: string, orderId: string, key: string, now: Date = NOW, extra: Record<string, unknown> = {}, env?: Record<string, string | undefined>) =>
  shop(now, env).paymentsPost(req("POST", "/api/payments", { as: `customer:${who}`, body: { orderId, ...extra }, headers: { "idempotency-key": key } }));
const paidEvent = (p: { providerPaymentId: string | null; amountCents: number; currency: string }) => ({ type: "payment.paid" as const, providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency as "EUR" });

// ---------- valid hold ----------

test("valid reservation: the payment is created, the order is payment_pending and the hold is extended to the payment window", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const before = await keysOf(order.id);
  assert.equal(before[0].reservedUntil!.getTime(), NOW.getTime() + RESERVATION_TTL_MS, "order creation holds for the 15 minute order hold");

  const r = await pay(c, order.id, at(5));
  assert.ok(r.ok && r.created);
  assert.deepEqual([r.order.status, r.order.paymentStatus, r.payment.amountCents], ["payment_pending", "pending", order.totalCents]);
  const after = await keysOf(order.id);
  assert.equal(after.length, 1);
  assert.deepEqual([after[0].status, after[0].reservedForOrderItemId], ["reserved", order.items[0].id]);
  assert.equal(after[0].reservedUntil!.getTime(), at(5).getTime() + PAYMENT_HOLD_MS, "held for 30 minutes from the payment start");
  await noViolations("payment started");
});

test("the payment window is configurable and never shortens a hold that is already longer", async () => {
  const v = await product(2);
  const c1 = await buyer();
  const c2 = await buyer();
  const o1 = await place(c1, [[v, 1]]);
  const o2 = await place(c2, [[v, 1]]);
  assert.ok((await pay(c1, o1.id, NOW, "pay-key-0001", 45 * MIN)).ok);
  assert.equal((await keysOf(o1.id))[0].reservedUntil!.getTime(), NOW.getTime() + 45 * MIN);
  // 5 minutes would end before the 15 minute order hold: the hold stays where it was
  assert.ok((await pay(c2, o2.id, NOW, "pay-key-0001", 5 * MIN)).ok);
  assert.equal((await keysOf(o2.id))[0].reservedUntil!.getTime(), NOW.getTime() + RESERVATION_TTL_MS);
});

test("through the API the window comes from PAYMENT_HOLD_MINUTES", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const res = await post(c, order.id, "pay-key-cfg-01", NOW, {}, { ...ENABLED_ENV, PAYMENT_HOLD_MINUTES: "45" });
  assert.equal(res.status, 201);
  // plus the margin that keeps the hold longer than the provider's checkout page (config.ts, PAYMENT_HOLD_MARGIN_MS)
  assert.equal((await keysOf(order.id))[0].reservedUntil!.getTime(), NOW.getTime() + 45 * MIN + PAYMENT_HOLD_MARGIN_MS);
});

// ---------- hold gone ----------

test("expired hold: payment is refused, nothing is written, the order stays pending and the key is untouched", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const before = await snapshot();
  const r = await pay(c, order.id, at(16));
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "expired");
  assert.deepEqual(await snapshot(), before);
  assert.equal(await t.db.payment.count(), 0);
});

test("one minute inside the hold is valid; the exact expiry instant is not", async () => {
  const v = await product(2);
  const c1 = await buyer();
  const c2 = await buyer();
  const o1 = await place(c1, [[v, 1]]);
  const o2 = await place(c2, [[v, 1]]);
  assert.ok((await pay(c1, o1.id, at(14))).ok);
  assert.equal(refused(await pay(c2, o2.id, at(15))), "reservation_unavailable", "reservedUntil <= now is expired, exactly as the reserve rule treats it");
});

test("a hold that lapsed and was bought by someone else is not claimed back: payment is refused and the other buyer keeps the key", async () => {
  const v = await product(1);
  const a = await buyer();
  const b = await buyer();
  const oa = await place(a, [[v, 1]]);
  const ob = await place(b, [[v, 1]], at(16)); // A's hold lapsed at minute 15: B takes the very same key
  const bKeys = await keysOf(ob.id);
  assert.equal(bKeys.length, 1);
  const r = await pay(a, oa.id, at(17));
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "missing");
  assert.deepEqual((await keysOf(ob.id)).map((k) => [k.id, k.status, k.reservedForOrderItemId]), bKeys.map((k) => [k.id, "reserved", ob.items[0].id]));
  assert.ok((await pay(b, ob.id, at(17))).ok, "B can still pay");
  await noViolations("late payer refused");
});

test("a hold already swept back to the pool is a missing reservation", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  assert.equal(await releaseExpiredReservations(t.db, at(16)), 1);
  const r = await pay(c, order.id, at(16));
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "missing");
  assert.equal(await t.db.payment.count(), 0);
});

test("a product with no licence key inventory (manual fulfilment) holds nothing and needs no hold: payment starts", async () => {
  const v = await product(0);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  assert.equal(await t.db.licenceInventory.count(), 0);
  const r = await pay(c, order.id);
  assert.ok(r.ok && r.created, "no stored keys is the Tresbizz manual-fulfilment case: nothing to reserve, so nothing blocks payment");
  assert.equal(await t.db.payment.count(), 1);
});

// ---------- reservation shape ----------

test("quantity 3: all three keys stay with the order and are extended together; losing any one refuses the payment", async () => {
  const v = await product(3);
  const c = await buyer();
  const order = await place(c, [[v, 3]]);
  assert.equal((await keysOf(order.id)).length, 3);
  const r = await pay(c, order.id, at(1));
  assert.ok(r.ok && r.created);
  const held = await keysOf(order.id);
  assert.equal(held.length, 3);
  assert.ok(held.every((k) => k.status === "reserved" && k.reservedUntil!.getTime() === at(1).getTime() + PAYMENT_HOLD_MS));
});

test("insufficient reservation quantity: 2 of 3 keys held is refused and extends nothing", async () => {
  const v = await product(3);
  const c = await buyer();
  const order = await place(c, [[v, 3]]);
  const [first] = await keysOf(order.id);
  await t.sql(`UPDATE "LicenceInventory" SET status = 'available', "reservedUntil" = NULL, "reservedForOrderItemId" = NULL WHERE id = $1`, [first.id]);
  const before = await snapshot();
  const r = await pay(c, order.id, at(1));
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "wrong_quantity");
  assert.deepEqual(await snapshot(), before, "the two remaining keys were not extended");
});

test("more keys held than ordered is refused too (fulfilment would otherwise assign the surplus)", async () => {
  const v = await product(2);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  await t.sql(`UPDATE "LicenceInventory" SET status = 'reserved', "reservedUntil" = $2, "reservedForOrderItemId" = $3 WHERE id = $1`, [spare.id, at(10), order.items[0].id]);
  const r = await pay(c, order.id);
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "wrong_quantity");
});

test("wrong-product reservation: a key of another product held for the line is refused", async () => {
  const v = await product(1);
  const other = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const [key] = await keysOf(order.id);
  await t.sql(`UPDATE "LicenceInventory" SET "variantId" = $2 WHERE id = $1`, [key.id, other.id]);
  const r = await pay(c, order.id);
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "wrong_product");
});

test("a key that is no longer reserved (assigned, invalid) is refused", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const [key] = await keysOf(order.id);
  await t.sql(`UPDATE "LicenceInventory" SET status = 'invalid', "reservedUntil" = NULL WHERE id = $1`, [key.id]);
  const r = await pay(c, order.id);
  assert.equal(refused(r), "reservation_unavailable");
  assert.equal(!r.ok && r.reason, "not_reserved");
});

test("multi-product order (2 + 1 keys): every line is checked, all three keys are extended together, and one broken line refuses all", async () => {
  const a = await product(2);
  const b = await product(1);
  const c = await buyer();
  const order = await place(c, [[a, 2], [b, 1]]);
  assert.equal((await keysOf(order.id)).length, 3);

  // break the second line only
  const bItem = order.items.find((i) => i.variantId === b.id)!;
  await t.sql(`UPDATE "LicenceInventory" SET status = 'available', "reservedUntil" = NULL, "reservedForOrderItemId" = NULL WHERE "reservedForOrderItemId" = $1`, [bItem.id]);
  const before = await snapshot();
  const r = await pay(c, order.id, at(2));
  assert.equal(refused(r), "reservation_unavailable");
  assert.deepEqual(await snapshot(), before, "line one's keys were not extended and no payment exists");
});

test("multi-product order that is healthy: both lines pass and all keys are extended", async () => {
  const a = await product(3);
  const b = await product(2);
  const c = await buyer();
  const order = await place(c, [[a, 2], [b, 1]]);
  const r = await pay(c, order.id, at(3));
  assert.ok(r.ok && r.created);
  const held = await keysOf(order.id);
  assert.equal(held.length, 3);
  assert.ok(held.every((k) => k.reservedUntil!.getTime() === at(3).getTime() + PAYMENT_HOLD_MS));
  assert.equal(r.payment.amountCents, order.totalCents);
  await noViolations("multi-product payment started");
});

test("the last available licence: the order that holds it can still be paid, though the catalogue shows the product as taken", async () => {
  const v = await product(1);
  const a = await buyer();
  const oa = await place(a, [[v, 1]]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 0, "A holds the only key");
  const [seen] = await getVariantsByIds(t.db, [v.id], "EUR", at(1));
  assert.equal(orderability(seen, true).orderable, false, "the catalogue's own orderability check calls the product out of stock");
  const r = await pay(a, oa.id, at(1));
  assert.ok(r.ok && r.created, "the payment-start check asks whether the ORDER holds its key, not whether the catalogue has stock");
  assert.equal((await keysOf(oa.id))[0].reservedUntil!.getTime(), at(1).getTime() + PAYMENT_HOLD_MS);
});

// ---------- order state ----------

test("cancelled order: refused, no payment, and the order is not revived", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  await transitionStoredOrder(t.db, order.id, "cancelled", { id: "admin:test" }, "test", NOW);
  const r = await pay(c, order.id);
  assert.equal(refused(r), "order_not_payable");
  assert.equal(await t.db.payment.count(), 0);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "cancelled");
});

test("a failed order cannot be paid again: the customer must check out again", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  await transitionStoredOrder(t.db, order.id, "failed", { id: "system" }, "test", NOW);
  assert.equal(refused(await pay(c, order.id, NOW, "pay-key-0002")), "order_not_payable");
});

test("already paid: the same request is idempotent (same payment, nothing extended); a different key is a conflict", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const first = await pay(c, order.id, NOW);
  assert.ok(first.ok);
  await t.db.payment.update({ where: { id: first.payment.id }, data: { providerPaymentId: "prov-ps-paid" } });
  const settled = await settleProviderEvent(t.db, "fake", { id: "evt-ps-paid", ...paidEvent({ providerPaymentId: "prov-ps-paid", amountCents: order.totalCents, currency: "EUR" }) }, NOW);
  assert.equal(settled.outcome, "applied");
  const state = await snapshot();

  const again = await pay(c, order.id, at(40), "pay-key-0001");
  assert.ok(again.ok && !again.created);
  assert.equal(again.payment.id, first.payment.id);
  assert.equal(refused(await pay(c, order.id, at(40), "pay-key-0002")), "payment_conflict");
  assert.deepEqual(await snapshot(), state);
  assert.equal(await t.db.payment.count(), 1);
});

test("already approved by staff: repeats are idempotent, a new payment is refused, and the assigned keys are not touched", async () => {
  const v = await product(2);
  const c = await buyer();
  const order = await place(c, [[v, 2]]);
  const first = await pay(c, order.id, NOW);
  assert.ok(first.ok);
  await t.db.payment.update({ where: { id: first.payment.id }, data: { providerPaymentId: "prov-ps-done" } });
  const settled = await settleProviderEvent(t.db, "fake", { id: "evt-ps-done", ...paidEvent({ providerPaymentId: "prov-ps-done", amountCents: order.totalCents, currency: "EUR" }) }, NOW);
  assert.equal(settled.fulfilment, "awaiting_review", "payment never delivers");
  assert.equal((await staffFulfil(t.db, order.id)).ok, true, "staff select the keys and approve");
  const state = await snapshot();
  assert.ok((await pay(c, order.id, at(60), "pay-key-0001")).ok);
  assert.equal(refused(await pay(c, order.id, at(60), "pay-key-0009")), "payment_conflict");
  assert.deepEqual(await snapshot(), state);
  assert.equal(await t.db.licenceAssignment.count(), 2);
  await noViolations("fulfilled order re-paid");
});

// ---------- concurrency ----------

test("two simultaneous payment starts with different keys: exactly one payment and one state transition", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const results = await Promise.all([pay(c, order.id, NOW, "pay-key-RACE-A"), pay(c, order.id, NOW, "pay-key-RACE-B")]);
  assert.equal(results.filter((r) => r.ok && r.created).length, 1);
  assert.deepEqual(results.filter((r) => !r.ok).map(refused), ["payment_conflict"]);
  assert.equal(await t.db.payment.count(), 1);
  assert.deepEqual((await t.db.orderStatusEvent.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "asc" } })).map((e) => e.toStatus), ["pending", "payment_pending"]);
  assert.equal((await keysOf(order.id))[0].reservedUntil!.getTime(), NOW.getTime() + PAYMENT_HOLD_MS);
});

test("repeated payment-start requests (same key, in parallel and later) create one payment and extend the hold once", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const results = await Promise.all(Array.from({ length: 6 }, () => pay(c, order.id, at(1), "pay-key-SAME")));
  assert.ok(results.every((r) => r.ok));
  assert.equal(results.filter((r) => r.ok && r.created).length, 1);
  const until = (await keysOf(order.id))[0].reservedUntil!.getTime();
  assert.equal(until, at(1).getTime() + PAYMENT_HOLD_MS);
  // a later retry (even after the original hold would have lapsed) returns the same payment and extends nothing
  const later = await pay(c, order.id, at(25), "pay-key-SAME");
  assert.ok(later.ok && !later.created);
  assert.equal((await keysOf(order.id))[0].reservedUntil!.getTime(), until, "a retry cannot stretch the hold");
  assert.equal(await t.db.payment.count(), 1);
});

test("two orders racing for the last key never both get to pay for it", async () => {
  const v = await product(1);
  const a = await buyer();
  const b = await buyer();
  const oa = await place(a, [[v, 1]]);
  // A's hold lapsed; B buys the key while A starts paying (both at minute 16)
  const [pa, ob] = await Promise.all([pay(a, oa.id, at(16)), place(b, [[v, 1]], at(16)).then((o) => o, () => null)]);
  assert.equal(refused(pa), "reservation_unavailable", "A started after its hold ended: refused whichever way the race goes");
  if (ob) assert.ok((await pay(b, ob.id, at(16))).ok);
  await noViolations("race for the last key");
});

test("reservation expiry race: a payment start against the expiry sweep always ends consistent (paid-for keys are never released)", async () => {
  const outcomes = { started: 0, refused: 0 };
  for (let i = 0; i < 8; i++) {
    await t.reset();
    const v = await product(2);
    const c = await buyer();
    const order = await place(c, [[v, 2]]);
    // The payment's clock says the hold is still valid (minute 14); the sweep's clock says it has run out (minute 16).
    const [r, swept] = await Promise.all([pay(c, order.id, at(14)), releaseExpiredReservations(t.db, at(16))]);
    const held = await keysOf(order.id);
    if (r.ok) {
      outcomes.started++;
      assert.equal(swept, 0, "the sweep must not release keys of a payment that started");
      assert.equal(held.length, 2);
      assert.ok(held.every((k) => k.status === "reserved" && k.reservedUntil!.getTime() === at(14).getTime() + PAYMENT_HOLD_MS), "every key is still held, extended");
      assert.equal(await t.db.payment.count(), 1);
    } else {
      outcomes.refused++;
      assert.equal(refused(r), "reservation_unavailable");
      assert.equal(swept, 2, "the sweep got there first and released both");
      assert.equal(held.length, 0);
      assert.equal(await t.db.payment.count(), 0);
      assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "pending");
    }
    await noViolations(`expiry race #${i}`);
  }
  assert.equal(outcomes.started + outcomes.refused, 8);
});

test("the expiry sweep skips keys another transaction holds locked (a payment start in flight) instead of waiting for or releasing them", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const [key] = await keysOf(order.id);
  let locked!: () => void;
  let release!: () => void;
  const lockedP = new Promise<void>((r) => (locked = r));
  const gate = new Promise<void>((r) => (release = r));
  const holder = t.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "LicenceInventory" WHERE id = ${key.id} FOR UPDATE`;
    locked();
    await gate;
  });
  await lockedP;
  assert.equal(await releaseExpiredReservations(t.db, at(16)), 0, "skipped, not released and not blocked");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: key.id } })).status, "reserved");
  release();
  await holder;
  assert.equal(await releaseExpiredReservations(t.db, at(16)), 1, "released once the lock is gone");
  assert.equal(await t.db.fulfilmentEvent.count({ where: { type: "reservation_released" } }), 1, "one release event, for the one key actually released");
});

test("a payment start waits for a concurrent webhook/fulfilment on the same order instead of interleaving with it", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const first = await pay(c, order.id, NOW);
  assert.ok(first.ok);
  await t.db.payment.update({ where: { id: first.payment.id }, data: { providerPaymentId: "prov-ps-conc" } });
  const ev = { id: "evt-ps-conc", ...paidEvent({ providerPaymentId: "prov-ps-conc", amountCents: order.totalCents, currency: "EUR" }) };
  const [settled, again] = await Promise.all([settleProviderEvent(t.db, "fake", ev, NOW), pay(c, order.id, NOW, "pay-key-OTHER")]);
  assert.equal(settled.fulfilment, "awaiting_review");
  assert.equal(refused(again), "payment_conflict", "an order with a payment never gets a second one, whichever commits first");
  assert.equal(await t.db.payment.count(), 1);
  assert.equal(await t.db.licenceAssignment.count(), 0, "the paid event delivers nothing");
  await noViolations("webhook racing a payment start");
});

// ---------- totals, prices, product state ----------

test("stored amounts that disagree are refused: a tampered order total never becomes a payment amount", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  await t.sql(`UPDATE "Order" SET "totalCents" = "totalCents" - 5000 WHERE id = $1`, [order.id]).catch(() => {});
  const stored = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  if (stored.totalCents === order.totalCents) {
    // the database itself refused the tamper (a CHECK): tamper with a line instead
    await t.sql(`UPDATE "OrderItem" SET "unitPriceCents" = 1 WHERE "orderId" = $1`, [order.id]);
  }
  const r = await pay(c, order.id);
  assert.equal(refused(r), "order_totals_mismatch");
  assert.equal(await t.db.payment.count(), 0);
});

test("a later price change does not block the order the customer already agreed to, and the payment amount is the stored total", async () => {
  const v = await product(1, { priceCents: 10_000 });
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  await t.db.variantPrice.updateMany({ where: { variantId: v.id }, data: { sellingPriceCents: 99_999 } });
  const r = await pay(c, order.id);
  assert.ok(r.ok && r.created);
  assert.equal(r.payment.amountCents, order.totalCents);
});

test("a product withdrawn from sale after the order was placed refuses the payment", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  await t.db.productVariant.update({ where: { id: v.id }, data: { status: "inactive" } });
  const r = await pay(c, order.id);
  assert.equal(refused(r), "item_unavailable");
  assert.equal(await t.db.payment.count(), 0);
});

test("a deleted product (the line no longer links to a variant) refuses the payment", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  await t.sql(`UPDATE "OrderItem" SET "variantId" = NULL WHERE "orderId" = $1`, [order.id]);
  assert.equal(refused(await pay(c, order.id)), "item_unavailable");
});

// ---------- the API boundary ----------

test("API: a refused payment is a structured, user-safe 409 that leaks no key, id, fingerprint or SQL", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const [key] = await keysOf(order.id);
  const res = await post(c, order.id, "pay-key-api-01", at(16));
  assert.equal(res.status, 409);
  const text = await res.text();
  const body = JSON.parse(text);
  assert.equal(body.error.code, "reservation_unavailable");
  assert.match(body.error.message, /no longer available/i);
  assert.match(body.error.message, /new checkout/i);
  assert.deepEqual(Object.keys(body.error).sort(), ["code", "message"]);
  const stored = await t.db.licenceInventory.findUniqueOrThrow({ where: { id: key.id } });
  for (const secret of [key.id, order.id, order.items[0].id, stored.keyCiphertext, stored.keyFingerprint, "TEST-PS", "SELECT", "LicenceInventory", "prisma", "wrong_quantity", "missing", "expired"]) {
    assert.ok(!text.includes(secret), `the response must not contain ${secret.slice(0, 12)}`);
  }
  assert.equal(await t.db.payment.count(), 0);
});

test("API: the refusal for an unpayable order is 409 order_not_payable and for someone else's order 404", async () => {
  const v = await product(1);
  const c = await buyer();
  const other = await buyer();
  const order = await place(c, [[v, 1]]);
  assert.equal((await post(other, order.id, "pay-key-api-02")).status, 404);
  await transitionStoredOrder(t.db, order.id, "cancelled", { id: "system" }, null, NOW);
  const res = await post(c, order.id, "pay-key-api-03");
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "order_not_payable");
});

test("API: a refused repeat after a payment exists keeps that payment exactly as it was", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const first = await post(c, order.id, "pay-key-api-04", NOW);
  assert.equal(first.status, 201);
  const created = (await first.json()).payment;
  // the hold ran out before the customer came back; they retry the same request
  const again = await post(c, order.id, "pay-key-api-04", at(60));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).payment.id, created.id, "the existing payment is returned as it is, not hidden or replaced");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: created.id } })).status, "pending");
  assert.equal(await t.db.payment.count(), 1);
});

test("API: client-supplied price, total, amount, status or key choice is rejected and changes nothing", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  const before = await snapshot();
  for (const extra of [{ amountCents: 1 }, { totalCents: 1 }, { priceCents: 1 }, { unitPriceCents: 1 }, { total: 1 }, { currency: "USD" }, { licenceId: "x" }, { inventoryId: "x" }, { reservedUntil: "2099-01-01T00:00:00Z" }, { holdMs: 999_999_999 }, { extendHold: true }]) {
    const res = await post(c, order.id, "pay-key-api-05", NOW, extra);
    assert.equal(res.status, 400, `${Object.keys(extra)[0]} must be refused`);
  }
  assert.deepEqual(await snapshot(), before);
  // the payment that IS created uses the stored total
  const ok = await post(c, order.id, "pay-key-api-06");
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).payment.amountCents, order.totalCents);
});

test("API: the client cannot mark an order paid or trigger fulfilment", async () => {
  const v = await product(1);
  const c = await buyer();
  const order = await place(c, [[v, 1]]);
  // 1. a payment request that claims to be paid
  for (const extra of [{ status: "paid" }, { paymentStatus: "paid" }, { fulfilmentStatus: "fulfilled" }, { paid: true }]) {
    assert.equal((await post(c, order.id, "pay-key-api-07", NOW, extra)).status, 400);
  }
  // 2. an unsigned or mis-signed "provider" event
  const started = await post(c, order.id, "pay-key-api-08");
  assert.equal(started.status, 201);
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId: order.id } });
  await t.db.payment.update({ where: { id: p.id }, data: { providerPaymentId: "prov-ps-forge" } });
  const forged = fake.signEvent({ ...paidEvent({ providerPaymentId: "prov-ps-forge", amountCents: p.amountCents, currency: p.currency }) });
  const wrongSig = await shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: { ...forged.headers, "x-fake-signature": "0".repeat(64) }, body: forged.rawBody }), ctx({ provider: "fake" }));
  assert.equal(wrongSig.status, 400);
  const unsigned = await shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: { "content-type": "application/json" }, body: forged.rawBody }), ctx({ provider: "fake" }));
  assert.equal(unsigned.status, 400);
  // 3. a customer calling the admin fulfilment endpoint
  const ful = await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: `customer:${c}`, body: { orderId: order.id } }));
  assert.ok([401, 403].includes(ful.status), `customer fulfilment attempt got ${ful.status}`);
  const stored = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([stored.status, stored.paymentStatus, stored.fulfilmentStatus], ["payment_pending", "pending", "unfulfilled"]);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  // only the signed provider event settles it
  const signed = shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: forged.headers, body: forged.rawBody }), ctx({ provider: "fake" }));
  assert.equal((await signed).status, 200);
  assert.deepEqual((({ status, paymentStatus, fulfilmentStatus }) => [status, paymentStatus, fulfilmentStatus])(await t.db.order.findUniqueOrThrow({ where: { id: order.id } })), ["paid", "paid", "unfulfilled"], "a signed provider event pays the order; it does not deliver");
  assert.equal(await t.db.licenceAssignment.count(), 0);
});

test("end to end: cart -> order -> payment start (hold extended) -> signed paid event -> fulfilment -> every key delivered exactly once", async () => {
  const a = await product(3);
  const b = await product(1);
  const c = await buyer();
  const order = await place(c, [[a, 3], [b, 1]]);
  const res = await post(c, order.id, "pay-key-e2e-001", at(2));
  assert.equal(res.status, 201);
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId: order.id } });
  await t.db.payment.update({ where: { id: p.id }, data: { providerPaymentId: "prov-ps-e2e" } });
  const signed = fake.signEvent(paidEvent({ providerPaymentId: "prov-ps-e2e", amountCents: p.amountCents, currency: p.currency }));
  const hook = await shop(at(20)).webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
  assert.equal(hook.status, 200, "the hold (extended at minute 2) was still live at minute 20, though the order hold alone would have ended at minute 15");
  assert.equal(await t.db.licenceAssignment.count(), 0, "paid: nothing delivered until staff approve");
  assert.equal((await staffFulfil(t.db, order.id, { now: at(20) })).ok, true);
  assert.equal(await t.db.licenceAssignment.count(), 4);
  assert.equal(new Set((await t.db.licenceAssignment.findMany()).map((x) => x.inventoryId)).size, 4);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).fulfilmentStatus, "fulfilled");
  await noViolations("end to end");
});
