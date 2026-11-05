import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { ProviderEvent } from "../commerce/payment";
import { parseTaxConfig } from "../commerce/tax";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, createCustomer, createVariant, ENABLED_ENV, NOW, TEST_KEY } from "../testing/fixtures";
import { stockLicenceKey } from "./licences";
import { addCartItem, getOrCreateCart } from "./carts";
import { createOrderFromCart, getOrderById } from "./orders";
import { attachProviderReference, failStartedPayment, getPaymentByProviderRef, getPaymentForCustomer, processProviderEvent, startPayment } from "./payments";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
});

let seq = 0;
async function newOrder() {
  const n = ++seq;
  const customerId = await createCustomer(t.db, `p${n}@example.test`);
  const v = await createVariant(t.db, { key: `p${n}`, priceCents: 10_000 });
  // Payment can only start for an order that holds a key, so the product is sold from a stocked key (reserved by createOrderFromCart).
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: `TEST-PAYMENTS-KEY-${n}` }, TEST_KEY);
  await getOrCreateCart(t.db, { customerId }, NOW);
  await addCartItem(t.db, { customerId }, v.publicId, 1, { commerceEnabled: true, now: NOW });
  const r = await createOrderFromCart(t.db, { customerId, idempotencyKey: `order-key-${n}-0001`, billingAddress: ADDRESS, taxConfig: parseTaxConfig(ENABLED_ENV.TAX_RULES_JSON), commerceEnabled: true, now: NOW });
  assert.ok(r.ok);
  return { customerId, order: r.order }; // 12,500 gross at the 25% test rate
}

async function startedPayment(providerPaymentId = `prov-${seq}`) {
  const { customerId, order } = await newOrder();
  const s = await startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  assert.ok(s.ok);
  assert.ok(await attachProviderReference(t.db, s.payment.id, providerPaymentId));
  return { customerId, orderId: order.id, paymentId: s.payment.id, providerPaymentId, amount: order.totalCents };
}

const event = (o: Partial<ProviderEvent> & { providerPaymentId: string }): ProviderEvent => ({ id: `evt-${Math.random()}`, type: "payment.paid", amountCents: 12_500, currency: "EUR", ...o });
const orderOf = async (id: string) => (await getOrderById(t.db, id))!;
const process = (e: ProviderEvent) => processProviderEvent(t.db, "fake", e, NOW);

// ---------- creating a payment ----------

test("create payment: the amount is the order's stored total, the order moves to payment_pending, the event is recorded", async () => {
  const { customerId, order } = await newOrder();
  const s = await startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  assert.ok(s.ok && s.created);
  assert.deepEqual([s.payment.amountCents, s.payment.currency, s.payment.status, s.payment.provider, s.payment.providerPaymentId], [12_500, "EUR", "pending", "fake", null]);
  const o = await orderOf(order.id);
  assert.deepEqual([o.status, o.paymentStatus], ["payment_pending", "pending"]);
  assert.deepEqual(o.events.map((e) => [e.from, e.to]), [[null, "pending"], ["pending", "payment_pending"]]);
  assert.equal(await t.db.payment.count(), 1);
});

test("idempotency: the same key returns the same payment and writes nothing; a different key cannot open a second payment", async () => {
  const { customerId, order } = await newOrder();
  const a = await startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  const b = await startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  assert.ok(a.ok && b.ok);
  assert.deepEqual([b.created, b.payment.id], [false, a.payment.id]);
  assert.equal((await orderOf(order.id)).events.length, 2); // no extra event
  const other = await startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-00002", provider: "fake", now: NOW });
  assert.deepEqual(other.ok ? null : other.code, "payment_conflict");
  assert.equal(await t.db.payment.count(), 1);
});

test("idempotency under concurrency: parallel identical requests create exactly one payment", async () => {
  const { customerId, order } = await newOrder();
  const results = await Promise.all(Array.from({ length: 6 }, () => startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-RACE1", provider: "fake", now: NOW })));
  assert.ok(results.every((r) => r.ok));
  assert.equal(results.filter((r) => r.ok && r.created).length, 1);
  assert.equal(new Set(results.map((r) => r.ok && r.payment.id)).size, 1);
  assert.equal(await t.db.payment.count(), 1);
});

test("payments are private: another customer's order cannot be paid for or read, and keys do not collide across customers", async () => {
  const one = await newOrder();
  const two = await newOrder();
  const steal = await startPayment(t.db, { customerId: two.customerId, orderId: one.order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  assert.deepEqual(steal.ok ? null : steal.code, "order_not_found");
  const mine = await startPayment(t.db, { customerId: one.customerId, orderId: one.order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  const theirs = await startPayment(t.db, { customerId: two.customerId, orderId: two.order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW }); // same client key, other order
  assert.ok(mine.ok && theirs.ok && mine.payment.id !== theirs.payment.id);
  assert.equal(await getPaymentForCustomer(t.db, two.customerId, mine.payment.id), null);
  assert.equal((await getPaymentForCustomer(t.db, one.customerId, mine.payment.id))?.id, mine.payment.id);
});

test("provider reference: attached once, unique per provider; a provider failure fails the payment and order together", async () => {
  const { customerId, order } = await newOrder();
  const s = await startPayment(t.db, { customerId, orderId: order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  assert.ok(s.ok);
  assert.equal(await attachProviderReference(t.db, s.payment.id, "prov-1"), true);
  assert.equal(await attachProviderReference(t.db, s.payment.id, "prov-2"), false); // already attached
  assert.equal((await getPaymentByProviderRef(t.db, "fake", "prov-1"))?.id, s.payment.id);
  assert.equal(await getPaymentByProviderRef(t.db, "other-provider", "prov-1"), null);

  const second = await newOrder();
  const s2 = await startPayment(t.db, { customerId: second.customerId, orderId: second.order.id, idempotencyKey: "pay-key-00001", provider: "fake", now: NOW });
  assert.ok(s2.ok);
  assert.equal(await attachProviderReference(t.db, s2.payment.id, "prov-1"), false); // same provider id on another payment is refused
  await failStartedPayment(t.db, s2.payment.id, "provider_error", NOW);
  const failed = await orderOf(second.order.id);
  assert.deepEqual([failed.status, failed.paymentStatus], ["failed", "failed"]);
  assert.deepEqual((await t.db.payment.findUniqueOrThrow({ where: { id: s2.payment.id } })).failureCode, "provider_error");
});

// ---------- webhooks ----------

test("a paid event settles the payment and the order and is recorded as processed", async () => {
  const p = await startedPayment();
  const r = await process(event({ id: "evt-paid", providerPaymentId: p.providerPaymentId }));
  assert.deepEqual(r, { outcome: "applied" });
  const o = await orderOf(p.orderId);
  assert.deepEqual([o.status, o.paymentStatus], ["paid", "paid"]);
  assert.deepEqual(o.events.map((e) => e.to), ["pending", "payment_pending", "paid"]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.paymentId } })).status, "paid");
  assert.ok((await t.db.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "fake", eventId: "evt-paid" } } })).processedAt);
});

test("duplicate webhook: the first delivery is processed, repeats are ignored and change nothing", async () => {
  const p = await startedPayment();
  const e = event({ id: "evt-dup", providerPaymentId: p.providerPaymentId });
  assert.deepEqual(await process(e), { outcome: "applied" });
  const snapshot = JSON.stringify(await orderOf(p.orderId));
  assert.deepEqual(await process(e), { outcome: "duplicate" });
  assert.deepEqual(await process(e), { outcome: "duplicate" });
  assert.equal(JSON.stringify(await orderOf(p.orderId)), snapshot);
  assert.equal(await t.db.paymentWebhookEvent.count(), 1);
});

test("duplicate webhook under concurrency: the same event delivered many times at once is applied exactly once", async () => {
  const p = await startedPayment();
  const e = event({ id: "evt-race", providerPaymentId: p.providerPaymentId });
  const results = await Promise.all(Array.from({ length: 8 }, () => process(e)));
  assert.equal(results.filter((r) => r.outcome === "applied").length, 1);
  assert.equal(results.filter((r) => r.outcome === "duplicate").length, 7);
  assert.deepEqual((await orderOf(p.orderId)).events.map((x) => x.to), ["pending", "payment_pending", "paid"]);
});

test("amount and currency mismatches never change the order, are remembered as rejected, and stay rejected on replay", async () => {
  const p = await startedPayment();
  const before = JSON.stringify(await orderOf(p.orderId));
  const wrongAmount = event({ id: "evt-amount", providerPaymentId: p.providerPaymentId, amountCents: 1 });
  const r = await process(wrongAmount);
  assert.equal(r.outcome, "rejected");
  assert.equal((await process(wrongAmount)).outcome, "rejected"); // replay of a rejected event is rejected again
  assert.equal((await process(event({ id: "evt-currency", providerPaymentId: p.providerPaymentId, currency: "USD" }))).outcome, "rejected");
  assert.equal(JSON.stringify(await orderOf(p.orderId)), before);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.paymentId } })).status, "pending");
  assert.equal(await t.db.paymentWebhookEvent.count({ where: { processedAt: null } }), 2);
  assert.deepEqual(await process(event({ id: "evt-ok", providerPaymentId: p.providerPaymentId })), { outcome: "applied" }); // the genuine event still works
});

test("an event for an unknown payment or order reference mutates nothing and is not marked processed (the provider can retry)", async () => {
  const p = await startedPayment();
  const before = JSON.stringify(await orderOf(p.orderId));
  assert.deepEqual(await process(event({ id: "evt-ghost", providerPaymentId: "prov-does-not-exist" })), { outcome: "unknown_payment" });
  assert.deepEqual(await processProviderEvent(t.db, "another-provider", event({ id: "evt-ghost2", providerPaymentId: p.providerPaymentId }), NOW), { outcome: "unknown_payment" });
  assert.equal(JSON.stringify(await orderOf(p.orderId)), before);
  assert.equal(await t.db.paymentWebhookEvent.count(), 0);
});

test("out-of-order events cannot undo a final state: failed after paid is ignored; paid after failed is a LATE CAPTURE (refunded and flagged), never a revival", async () => {
  const paid = await startedPayment("prov-ooo-1");
  await process(event({ id: "e1", providerPaymentId: paid.providerPaymentId }));
  assert.deepEqual(await process(event({ id: "e2", type: "payment.failed", providerPaymentId: paid.providerPaymentId })), { outcome: "ignored" });
  assert.deepEqual([(await orderOf(paid.orderId)).status, (await t.db.payment.findUniqueOrThrow({ where: { id: paid.paymentId } })).status], ["paid", "paid"]);

  const failed = await startedPayment("prov-ooo-2");
  assert.deepEqual(await process(event({ id: "e3", type: "payment.failed", failureCode: "declined", providerPaymentId: failed.providerPaymentId })), { outcome: "applied" });
  // Money the provider says it took for an order that already failed: the order stays failed (and gets no licence), the payment is recorded
  // as paid because it WAS, a refund is requested and an exception raised (full coverage: src/server/jobs/lifecycle.integration.ts).
  const late = await process(event({ id: "e4", providerPaymentId: failed.providerPaymentId }));
  assert.equal(late.outcome, "late_capture");
  const o = await orderOf(failed.orderId);
  assert.deepEqual([o.status, o.paymentStatus], ["failed", "paid"]);
  assert.equal(await t.db.refund.count({ where: { orderId: failed.orderId } }), 1);
  assert.equal(await t.db.opsException.count({ where: { orderId: failed.orderId, type: "late_capture" } }), 1);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: failed.paymentId } })).failureCode, "declined");

  const early = await startedPayment("prov-ooo-3");
  assert.deepEqual(await process(event({ id: "e5", type: "payment.refunded", refundedCents: 100, providerPaymentId: early.providerPaymentId })), { outcome: "ignored" }); // nothing to refund yet
  assert.equal((await orderOf(early.orderId)).status, "payment_pending");
});

test("refunds: partial then full move the payment and order through their refund states", async () => {
  const p = await startedPayment();
  await process(event({ id: "r0", providerPaymentId: p.providerPaymentId }));
  assert.deepEqual(await process(event({ id: "r1", type: "payment.refunded", refundedCents: 5_000, providerPaymentId: p.providerPaymentId })), { outcome: "applied" });
  assert.equal((await orderOf(p.orderId)).status, "partially_refunded");
  assert.deepEqual(await process(event({ id: "r2", type: "payment.refunded", refundedCents: 12_500, providerPaymentId: p.providerPaymentId })), { outcome: "applied" });
  const o = await orderOf(p.orderId);
  assert.deepEqual([o.status, o.paymentStatus], ["refunded", "refunded"]);
  assert.equal((await process(event({ id: "r3", type: "payment.refunded", refundedCents: 99_999, providerPaymentId: p.providerPaymentId }))).outcome, "rejected"); // more than was paid
});

test("rollback: if writing the result fails, the event is neither applied nor marked processed, and a retry succeeds", async () => {
  const p = await startedPayment();
  await t.sql(`CREATE FUNCTION fail_pay() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER fail_pay BEFORE UPDATE ON "Payment" FOR EACH ROW EXECUTE FUNCTION fail_pay()`);
  const e = event({ id: "evt-roll", providerPaymentId: p.providerPaymentId });
  await assert.rejects(process(e), /simulated failure/);
  const o = await orderOf(p.orderId);
  assert.deepEqual([o.status, o.paymentStatus], ["payment_pending", "pending"]);
  assert.equal(await t.db.paymentWebhookEvent.count(), 0);
  await t.sql(`DROP TRIGGER fail_pay ON "Payment"`);
  assert.deepEqual(await process(e), { outcome: "applied" });
});
