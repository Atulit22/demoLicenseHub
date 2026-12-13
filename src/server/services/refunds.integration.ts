// Refunds against real PostgreSQL through the real handlers: the ledger, over-refund and double-refund protection, the provider
// boundary (a refund is "processing" until the provider confirms; no provider => failed, never "succeeded"), duplicate webhooks,
// licence-aware behaviour and authorization. Keys are synthetic strings. The fake provider is test-only.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
let t: TestDatabase;
let evt = 0;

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

type Env = Record<string, string | undefined>;
const admin = (o: { id?: string; role?: "admin" | "super_admin"; env?: Env } = {}) => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: o.id ?? "test-admin", role: o.role ?? "super_admin" }, ...(o.env ? { env: o.env } : {}) }) as never);
const shop = (env?: Env) => buildHandlers(testDeps(t.db, env ? { env } : {}));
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
async function placeOrder(who: { as: string }, lines: { publicId: string; quantity: number }[], key: string) {
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  for (const l of lines) assert.ok([200, 201].includes((await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: l.publicId, quantity: l.quantity } }))).status));
  const res = await h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": key } }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  return (await json(res)).order.id as string;
}
const webhook = (signed: { rawBody: string; headers: Record<string, string> }) => shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));

/** A settled order: placed, payment started, "paid" webhook delivered, keys assigned. */
async function paidOrder(n = 2, sku = "R1") {
  await createVariant(t.db, { key: sku.toLowerCase(), sku: `${sku}-SKU` });
  await importKeys(`${sku}-SKU`, Array.from({ length: n }, (_, i) => `${sku}-KEY-${i + 1}`));
  const alice = await buyer(`alice-${sku.toLowerCase()}@example.test`);
  const orderId = await placeOrder(alice, [{ publicId: `test-${sku.toLowerCase()}`, quantity: n }], `order-key-${sku}-1`);
  return settle(alice, orderId);
}
async function settle(alice: { id: string; as: string }, orderId: string) {
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId }, headers: { "idempotency-key": `pay-key-${orderId.slice(0, 12)}` } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId } });
  const done = await webhook(fake.signEvent({ id: `evt-paid-${p.id}`, type: "payment.paid", providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency }));
  assert.equal(done.status, 200);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true); // payment never delivers; staff select the key(s)
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "fulfilled");
  return { alice, orderId, payment: await t.db.payment.findUniqueOrThrow({ where: { id: p.id } }) };
}
let k = 0;
const refundAs = (a: ReturnType<typeof admin>, paymentId: string, body: Record<string, unknown>, key = `refund-key-${++k}-xxxx`, as?: string) =>
  a.refundPost(req("POST", `/api/admin/payments/${paymentId}/refunds`, { body: { confirm: true, reason: "Customer request", ...body }, headers: { "idempotency-key": key }, as }), ctx({ id: paymentId }));
const refund = (paymentId: string, body: Record<string, unknown>, key?: string) => refundAs(admin(), paymentId, body, key);
const refundEvent = (type: "refund.succeeded" | "refund.failed", p: { providerPaymentId: string | null; currency: string }, r: { providerRefundId: string | null; amountCents: number }, extra: Record<string, unknown> = {}) =>
  webhook(fake.signEvent({ id: `evt-${type}-${++evt}`, type, providerPaymentId: p.providerPaymentId!, providerRefundId: r.providerRefundId!, amountCents: r.amountCents, currency: p.currency, ...extra } as never));
const keyStates = async () => Object.fromEntries((await t.db.licenceInventory.groupBy({ by: ["status"], _count: true })).map((g) => [g.status, g._count]));
const committed = async (paymentId: string) => (await t.db.refund.findMany({ where: { paymentId, status: { in: ["requested", "processing", "succeeded"] } } })).reduce((n, r) => n + r.amountCents, 0);
const auditCount = (action: string) => t.db.adminAuditLog.count({ where: { action } });

test("a full refund is 'processing' until the provider confirms; only then do payment, order and licences change", async () => {
  const { orderId, payment } = await paidOrder(2);
  const res = await refund(payment.id, { amountCents: payment.amountCents });
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  const view = (await json(res)).data;
  assert.deepEqual([view.status, view.amountCents, view.currency], ["processing", payment.amountCents, payment.currency]);
  assert.ok(view.providerRefundId);
  // The provider has accepted it but not paid out: nothing the customer holds has changed, and nothing claims the money moved.
  assert.deepEqual([(await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, (await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status], ["paid", "fulfilled"]);
  assert.deepEqual(await keyStates(), { assigned: 2 });

  assert.equal((await refundEvent("refund.succeeded", payment, view)).status, 200);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([o.status, o.paymentStatus, (await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status], ["refunded", "refunded", "refunded"]);
  const r = await t.db.refund.findUniqueOrThrow({ where: { id: view.id } });
  assert.deepEqual([r.status, r.completedAt !== null, r.actor], ["succeeded", true, "admin:test-admin"]);
  assert.deepEqual(await keyStates(), { revoked: 2 });
  assert.equal(await t.db.licenceAssignment.count({ where: { revokedAt: { not: null } } }), 2);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "licence_revoked" } }), 1);
  for (const a of ["refund.request", "refund.process", "refund.complete"]) assert.equal(await auditCount(a), 1, a);
  assert.deepEqual(await inventoryViolations(t), []);
  // nothing left to refund
  assert.equal((await refund(payment.id, { amountCents: 1 })).status, 409);
});

test("partial refunds: remaining is derived; an over-refund is refused even before the first is confirmed", async () => {
  const { payment } = await paidOrder(2);
  const total = payment.amountCents;
  const first = await refund(payment.id, { amountCents: 3_000 });
  assert.equal(first.status, 201);
  const tooMuch = await refund(payment.id, { amountCents: total - 3_000 + 1 });
  assert.equal(tooMuch.status, 409);
  const body = await json(tooMuch);
  assert.equal(body.error.code, "exceeds_refundable");
  assert.deepEqual(body.error.details, [`refundableCents: ${total - 3_000}`]);
  assert.equal((await refund(payment.id, { amountCents: total - 3_000 })).status, 201);
  assert.equal((await refund(payment.id, { amountCents: 1 })).status, 409);
  assert.equal(await committed(payment.id), total);
  // invalid amounts never reach the ledger
  for (const bad of [0, -5, 1.5, "100", null]) assert.equal((await refund(payment.id, { amountCents: bad })).status, 400, JSON.stringify(bad));
  assert.equal(await t.db.refund.count(), 2);
});

test("a partial refund then confirmation leaves the order partially refunded and the licences untouched", async () => {
  const { orderId, payment } = await paidOrder(2);
  const view = (await json(await refund(payment.id, { amountCents: 3_000 }))).data;
  await refundEvent("refund.succeeded", payment, view);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([o.status, o.paymentStatus, (await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status], ["partially_refunded", "partially_refunded", "partially_refunded"]);
  assert.deepEqual(await keyStates(), { assigned: 2 });
  // second partial completing the payment moves it to refunded and withdraws the keys
  const rest = (await json(await refund(payment.id, { amountCents: payment.amountCents - 3_000 }))).data;
  await refundEvent("refund.succeeded", payment, rest);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "refunded");
  assert.deepEqual(await keyStates(), { revoked: 2 });
});

test("the same Idempotency-Key is the same refund; a different key is a different one", async () => {
  const { payment } = await paidOrder(1);
  const a = await refund(payment.id, { amountCents: 1_000 }, "same-key-0001");
  const b = await refund(payment.id, { amountCents: 1_000 }, "same-key-0001");
  assert.deepEqual([a.status, b.status], [201, 200]);
  assert.equal((await json(a)).data.id, (await json(b)).data.id);
  assert.equal(await t.db.refund.count(), 1);
  assert.equal(await auditCount("refund.request"), 1);
  assert.equal((await refund(payment.id, { amountCents: 1_000 }, "other-key-0002")).status, 201);
  assert.equal(await t.db.refund.count(), 2);
  const noKey = await admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { amountCents: 1, reason: "x y z", confirm: true } }), ctx({ id: payment.id }));
  assert.equal(noKey.status, 400);
});

test("concurrent refunds: the combined total never exceeds the captured payment", async () => {
  const { payment } = await paidOrder(2);
  const chunk = Math.floor(payment.amountCents * 0.4);
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => refund(payment.id, { amountCents: chunk }, `race-key-${i}-aaaa`)));
  const granted = results.filter((r) => r.status === 201).length;
  assert.equal(granted, 2); // 40% + 40% fits, a third 40% does not
  assert.ok(results.filter((r) => r.status !== 201).every((r) => r.status === 409));
  assert.equal(await committed(payment.id), chunk * 2);
  assert.ok((await committed(payment.id)) <= payment.amountCents);
  assert.equal(await t.db.refund.count(), 2);
});

test("concurrent identical requests (same key) create exactly one refund", async () => {
  const { payment } = await paidOrder(1);
  const results = await Promise.all(Array.from({ length: 5 }, () => refund(payment.id, { amountCents: 2_000 }, "double-click-0001")));
  assert.ok(results.every((r) => r.status === 201 || r.status === 200));
  assert.equal(new Set((await Promise.all(results.map(json))).map((b) => b.data.id)).size, 1);
  assert.equal(await t.db.refund.count(), 1);
  assert.equal(await committed(payment.id), 2_000);
});

test("duplicate provider webhooks: one completion, one set of licence changes, one audit record", async () => {
  const { orderId, payment } = await paidOrder(2);
  const view = (await json(await refund(payment.id, { amountCents: payment.amountCents }))).data;
  const signed = fake.signEvent({ id: "evt-dup-1", type: "refund.succeeded", providerPaymentId: payment.providerPaymentId!, providerRefundId: view.providerRefundId, amountCents: view.amountCents, currency: payment.currency } as never);
  const [a, b, c] = await Promise.all([webhook(signed), webhook(signed), webhook(signed)]);
  const outcomes = (await Promise.all([a, b, c].map(json))).map((x) => x.outcome).sort();
  assert.deepEqual(outcomes, ["applied", "duplicate", "duplicate"]);
  // a replay under a NEW event id changes nothing either: the refund is already final
  assert.equal((await json(await refundEvent("refund.succeeded", payment, view))).outcome, "ignored");
  assert.equal(await auditCount("refund.complete"), 1);
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId, toStatus: "refunded" } }), 1);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "licence_revoked" } }), 1);
  assert.equal(await t.db.refund.count({ where: { status: "succeeded" } }), 1);
});

test("a refund event with the wrong amount, wrong currency or unknown refund is not applied", async () => {
  const { orderId, payment } = await paidOrder(1);
  const view = (await json(await refund(payment.id, { amountCents: 2_000 }))).data;
  assert.equal((await refundEvent("refund.succeeded", payment, { providerRefundId: view.providerRefundId, amountCents: 2_001 })).status, 422);
  assert.equal((await refundEvent("refund.succeeded", { ...payment, currency: "USD" }, view)).status, 422);
  assert.equal((await refundEvent("refund.succeeded", payment, { providerRefundId: "fake_refund_unknown", amountCents: 2_000 })).status, 404);
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, "processing");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "fulfilled");
});

test("no payment provider configured: the refund FAILS (never 'succeeded'), frees its amount, and can be retried", async () => {
  const { orderId, payment } = await paidOrder(1);
  const noProvider: Env = { ...ENABLED_ENV, PAYMENT_PROVIDER: undefined };
  const res = await refundAs(admin({ env: noProvider }), payment.id, { amountCents: payment.amountCents });
  assert.equal(res.status, 201);
  const view = (await json(res)).data;
  assert.deepEqual([view.status, view.failureCode], ["failed", "provider_not_configured"]);
  assert.deepEqual([(await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, (await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status], ["paid", "fulfilled"]);
  assert.deepEqual(await keyStates(), { assigned: 1 });
  assert.equal(await committed(payment.id), 0); // a failed refund gives its amount back
  assert.equal(await auditCount("refund.fail"), 1);

  // retry while still unconfigured: fails again, attempts counted
  const again = await admin({ env: noProvider }).refundRetryPost(req("POST", `/api/admin/refunds/${view.id}/retry`, { body: { confirm: true, reason: "Retry after outage" } }), ctx({ id: view.id }));
  assert.equal(again.status, 200);
  assert.deepEqual([(await json(again)).data.status, (await json(again)).data.attempts], ["failed", 2]);
  // retry once a provider is configured: processing, same provider idempotency key (the refund id)
  const ok = await admin().refundRetryPost(req("POST", `/api/admin/refunds/${view.id}/retry`, { body: { confirm: true, reason: "Provider configured" } }), ctx({ id: view.id }));
  assert.deepEqual([(await json(ok)).data.status, (await json(ok)).data.attempts], ["processing", 3]);
  assert.equal(await auditCount("refund.retry"), 2);
  // retrying something already processing does not send it again
  const twice = await admin().refundRetryPost(req("POST", `/api/admin/refunds/${view.id}/retry`, { body: { confirm: true, reason: "Double click" } }), ctx({ id: view.id }));
  assert.equal((await json(twice)).data.attempts, 3);
});

test("a provider failure event frees the amount; a later success is still accepted (provider is the source of truth)", async () => {
  const { orderId, payment } = await paidOrder(1);
  const view = (await json(await refund(payment.id, { amountCents: payment.amountCents }))).data;
  assert.equal((await refundEvent("refund.failed", payment, view, { failureCode: "insufficient_funds" })).status, 200);
  assert.deepEqual([(await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, (await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).failureCode], ["failed", "insufficient_funds"]);
  assert.equal(await committed(payment.id), 0);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "fulfilled");
  // the provider later confirms after all
  assert.equal((await refundEvent("refund.succeeded", payment, view)).status, 200);
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, "succeeded");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "refunded");
  // and a failure arriving after success cannot undo it
  assert.equal((await json(await refundEvent("refund.failed", payment, view))).outcome, "ignored");
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, "succeeded");
});

test("refund before payment, and for a payment that is not settled, is refused", async () => {
  await createVariant(t.db, { key: "u1", sku: "U1-SKU" });
  await importKeys("U1-SKU", ["U1-KEY-1"]);
  const alice = await buyer("alice-u1@example.test");
  const orderId = await placeOrder(alice, [{ publicId: "test-u1", quantity: 1 }], "order-key-u1");
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId }, headers: { "idempotency-key": "pay-key-u1xx" } }));
  assert.equal(pay.status, 201);
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId } });
  const res = await refund(p.id, { amountCents: 100 });
  assert.equal(res.status, 409);
  assert.equal((await json(res)).error.code, "payment_not_refundable");
  assert.equal(await t.db.refund.count(), 0);
  assert.equal((await refund("no-such-payment-1", { amountCents: 100 })).status, 404);
});

test("RBAC: only refunds:process (super_admin) can refund; customers and plain admins get 403 and nothing is written", async () => {
  const { alice, payment } = await paidOrder(1);
  const plain = await refundAs(admin({ id: "plain-admin", role: "admin" }), payment.id, { amountCents: 100 });
  assert.equal(plain.status, 403);
  const cust = await refundAs(admin(), payment.id, { amountCents: 100 }, undefined, alice.as);
  assert.equal(cust.status, 403);
  const anon = await refundAs(admin(), payment.id, { amountCents: 100 }, undefined, "none");
  assert.equal(anon.status, 401);
  const retry = await admin({ id: "plain-admin", role: "admin" }).refundRetryPost(req("POST", "/api/admin/refunds/x1/retry", { body: { confirm: true, reason: "no way" } }), ctx({ id: "x1" }));
  assert.equal(retry.status, 403);
  assert.equal(await t.db.refund.count(), 0);
  // the server-owned fields cannot be supplied
  assert.equal((await refund(payment.id, { amountCents: 100, status: "succeeded" })).status, 400);
  assert.equal((await refund(payment.id, { amountCents: 100, currency: "USD" })).status, 400);
  assert.equal((await refundAs(admin(), payment.id, { amountCents: 100, confirm: false })).status, 400);
});

test("a revealed licence is NOT refunded automatically: denied by default, allowed only by policy plus acknowledgement", async () => {
  const { alice, orderId, payment } = await paidOrder(2);
  const assignment = await t.db.licenceAssignment.findFirstOrThrow({ where: { orderItem: { orderId } } });
  const rev = await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: alice.as, body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
  assert.equal(rev.status, 200);
  assert.deepEqual(await keyStates(), { assigned: 1, delivered: 1 });

  const denied = await refund(payment.id, { amountCents: payment.amountCents });
  assert.equal(denied.status, 409);
  assert.equal((await json(denied)).error.code, "licence_revealed");
  assert.equal(await t.db.refund.count(), 0);

  const allow = admin({ env: { ...ENABLED_ENV, REFUND_REVEALED_KEYS: "allow" } });
  const noAck = await refundAs(allow, payment.id, { amountCents: payment.amountCents });
  assert.equal((await json(noAck)).error.code, "revealed_ack_required");
  const acked = await refundAs(allow, payment.id, { amountCents: payment.amountCents, revealedAcknowledged: true });
  assert.equal(acked.status, 201);
  const meta = (await t.db.adminAuditLog.findFirstOrThrow({ where: { action: "refund.request" } })).metadata as Record<string, unknown>;
  assert.deepEqual([meta.revealedLicences, meta.revealedAcknowledged], [1, true]);
  assert.ok(!JSON.stringify(meta).includes("-KEY-")); // no key in the audit record
  const view = (await json(acked)).data;
  await refundEvent("refund.succeeded", payment, view);
  assert.deepEqual(await keyStates(), { revoked: 2 }); // the revealed key is withdrawn with the refund
});

test("a partially fulfilled order is refunded per line: the other line keeps its licence", async () => {
  await createVariant(t.db, { key: "pa", sku: "PA-SKU" });
  await createVariant(t.db, { key: "pb", sku: "PB-SKU" });
  await importKeys("PA-SKU", ["PA-KEY-1"]);
  await importKeys("PB-SKU", ["PB-KEY-1"]);
  const alice = await buyer("alice-lines@example.test");
  const orderId = await placeOrder(alice, [{ publicId: "test-pa", quantity: 1 }, { publicId: "test-pb", quantity: 1 }], "order-key-lines");
  const { payment } = await settle(alice, orderId);
  const items = await t.db.orderItem.findMany({ where: { orderId }, orderBy: { id: "asc" } });
  const [lineA, lineB] = items;

  // more than the line's own total is refused even though the payment has room
  const over = await refund(payment.id, { amountCents: lineA.totalCents + 1, orderItemId: lineA.id });
  assert.equal(over.status, 409);
  assert.equal((await json(over)).error.code, "exceeds_line_total");
  assert.equal((await refund(payment.id, { amountCents: 100, orderItemId: "not-an-item-of-this-order" })).status, 422);

  const view = (await json(await refund(payment.id, { amountCents: lineA.totalCents, orderItemId: lineA.id }))).data;
  await refundEvent("refund.succeeded", payment, view);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([o.status, o.paymentStatus], ["partially_refunded", "partially_refunded"]);
  const stateOf = async (itemId: string) => (await t.db.licenceAssignment.findMany({ where: { orderItemId: itemId }, include: { inventory: true } })).map((a) => [a.inventory.status, a.revokedAt !== null]);
  assert.deepEqual(await stateOf(lineA.id), [["revoked", true]]);
  assert.deepEqual(await stateOf(lineB.id), [["assigned", false]]);
  // the line is used up: a second refund on it is refused, the other line can still be refunded
  assert.equal((await refund(payment.id, { amountCents: 1, orderItemId: lineA.id })).status, 409);
  const second = await refund(payment.id, { amountCents: lineB.totalCents, orderItemId: lineB.id });
  assert.equal(second.status, 201);
  await refundEvent("refund.succeeded", payment, (await json(second)).data);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "refunded");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("the refund ledger is append-only in the database: amounts cannot change, rows cannot be deleted, a finished refund is frozen", async () => {
  const { payment } = await paidOrder(1);
  const view = (await json(await refund(payment.id, { amountCents: 1_000 }))).data;
  await assert.rejects(t.sql(`UPDATE "Refund" SET "amountCents" = 5 WHERE id = $1`, [view.id]), /append-only/);
  await assert.rejects(t.sql(`UPDATE "Refund" SET "reason" = 'edited' WHERE id = $1`, [view.id]), /append-only/);
  await assert.rejects(t.sql(`DELETE FROM "Refund" WHERE id = $1`, [view.id]), /append-only/);
  await assert.rejects(t.sql(`UPDATE "Refund" SET "amountCents" = 0 WHERE id = $1`, [view.id]));
  await refundEvent("refund.succeeded", payment, view);
  await assert.rejects(t.sql(`UPDATE "Refund" SET status = 'failed' WHERE id = $1`, [view.id]), /finished/);
});

test("a refund the provider makes by itself (payment.refunded, cumulative) lands in the ledger and is idempotent", async () => {
  const { orderId, payment } = await paidOrder(1);
  const ev = (id: string, refundedCents: number) => webhook(fake.signEvent({ id, type: "payment.refunded", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency, refundedCents }));
  assert.equal((await ev("evt-own-1", 2_000)).status, 200);
  assert.equal((await ev("evt-own-1", 2_000)).status, 200); // replay
  assert.equal((await ev("evt-own-2", 2_000)).status, 200); // same cumulative total again: nothing new
  assert.equal(await t.db.refund.count(), 1);
  const r = await t.db.refund.findFirstOrThrow();
  assert.deepEqual([r.amountCents, r.status, r.actor], [2_000, "succeeded", "provider:fake"]);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "partially_refunded");
  assert.equal((await ev("evt-own-3", payment.amountCents + 1)).status, 422); // more than was paid
  assert.equal((await ev("evt-own-4", payment.amountCents)).status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "refunded");
  assert.equal(await committed(payment.id), payment.amountCents);
});

test("what a customer can learn: refund state in the order list, no provider ids, no admin detail", async () => {
  const { alice, payment } = await paidOrder(1);
  const view = (await json(await refund(payment.id, { amountCents: 1_000 }))).data;
  const list = async () => (await json(await shop().ordersGet(req("GET", "/api/orders", { as: alice.as })))).orders[0];
  assert.deepEqual([(await list()).refund.refundedCents, (await list()).refund.pendingCents], [0, 1_000]);
  await refundEvent("refund.succeeded", payment, view);
  assert.deepEqual([(await list()).refund.refundedCents, (await list()).refund.pendingCents], [1_000, 0]);
  const text = JSON.stringify(await list());
  for (const secret of [view.providerRefundId, view.id, "provider", "actor", "test-admin"]) assert.ok(!text.includes(secret), secret);
});

// =============================== verification: line integrity ===============================

test("a refund can only name a line of ITS OWN order: unknown and foreign lines are refused by the app and by the database", async () => {
  const one = await paidOrder(1, "R1");
  const two = await paidOrder(1, "R2");
  const foreign = await t.db.orderItem.findFirstOrThrow({ where: { orderId: two.orderId } });
  const own = await t.db.orderItem.findFirstOrThrow({ where: { orderId: one.orderId } });

  for (const bad of [foreign.id, "no-such-line-0001"]) {
    const res = await refund(one.payment.id, { amountCents: 100, orderItemId: bad });
    assert.deepEqual([res.status, (await json(res)).error.code], [422, "invalid_item"], bad);
  }
  assert.equal(await t.db.refund.count(), 0);

  // The line cap belongs to the named line only: a refund on the other order's line never reduces or inflates this one's allowance.
  assert.equal((await refund(one.payment.id, { amountCents: own.totalCents, orderItemId: own.id })).status, 201);
  assert.equal((await refund(two.payment.id, { amountCents: foreign.totalCents, orderItemId: foreign.id })).status, 201);
  assert.equal((await refund(one.payment.id, { amountCents: 1, orderItemId: own.id })).status, 409);

  // The database refuses what the application would never write: a line of another order, or an unknown line.
  const forged = (orderItemId: string) => t.db.refund.create({ data: { paymentId: one.payment.id, orderId: one.orderId, orderItemId, amountCents: 1, currency: one.payment.currency, reason: "forged", idempotencyKey: `forged-${orderItemId}`, actor: "test" } });
  await assert.rejects(forged(foreign.id), /foreign key/i);
  await assert.rejects(forged("no-such-line-0001"), /foreign key/i);
  // A line that has refunds cannot be deleted, nor its order.
  await assert.rejects(t.sql(`DELETE FROM "OrderItem" WHERE id = $1`, [own.id]), /foreign key|violates/i);
  await assert.rejects(t.sql(`DELETE FROM "Order" WHERE id = $1`, [one.orderId]), /foreign key|violates/i);
  assert.equal(await t.db.refund.count(), 2);
  assert.deepEqual(await inventoryViolations(t), []);
});

// =============================== verification: provider-originated events ===============================

test("refund events must be signed: unsigned, mis-signed or wrongly-keyed events change nothing", async () => {
  const { orderId, payment } = await paidOrder(1);
  const view = (await json(await refund(payment.id, { amountCents: 2_000 }))).data;
  const body = { type: "refund.succeeded", providerPaymentId: payment.providerPaymentId!, providerRefundId: view.providerRefundId, amountCents: 2_000, currency: payment.currency } as never;
  const good = fake.signEvent({ id: "evt-auth-1", ...(body as object) } as never);
  const other = createFakePaymentProvider({ webhookSecret: "some-other-secret" }).signEvent({ id: "evt-auth-2", ...(body as object) } as never);
  const tampered = { rawBody: good.rawBody.replace("2000", "1999"), headers: good.headers };
  const unsigned = { rawBody: good.rawBody, headers: { "content-type": "application/json" } };
  for (const [label, evt] of [["unsigned", unsigned], ["wrong secret", other], ["tampered body", tampered]] as const) {
    assert.equal((await webhook(evt)).status, 400, label);
  }
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, "processing");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "fulfilled");
  assert.equal(await t.db.paymentWebhookEvent.count({ where: { eventId: { in: ["evt-auth-1", "evt-auth-2"] } } }), 0);
  assert.equal((await webhook(good)).status, 200); // only the genuine one is applied
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, "succeeded");
});

test("a refund event cannot be attached to another payment or order: the refund is looked up under the event's own payment", async () => {
  const a = await paidOrder(1, "R1");
  const b = await paidOrder(1, "R2");
  const view = (await json(await refund(a.payment.id, { amountCents: 2_000 }))).data;
  // payment B's reference with payment A's refund id
  const res = await refundEvent("refund.succeeded", b.payment, view);
  assert.equal(res.status, 404);
  assert.equal((await json(res)).error.code, "unknown_refund");
  assert.deepEqual([(await t.db.refund.findUniqueOrThrow({ where: { id: view.id } })).status, (await t.db.order.findUniqueOrThrow({ where: { id: b.orderId } })).status, (await t.db.order.findUniqueOrThrow({ where: { id: a.orderId } })).status], ["processing", "fulfilled", "fulfilled"]);
  assert.equal(await t.db.refund.count({ where: { paymentId: b.payment.id } }), 0);
  // the unmatched event is not recorded as processed, so the provider can deliver it again later
  assert.equal(await t.db.paymentWebhookEvent.count({ where: { eventId: { startsWith: "evt-refund.succeeded" } } }), 0);
});

test("refunds can never be completed beyond the captured amount, even when a failed one is confirmed late", async () => {
  const { orderId, payment } = await paidOrder(1);
  const sixty = Math.floor(payment.amountCents * 0.6);
  const first = (await json(await refund(payment.id, { amountCents: sixty }))).data;
  assert.equal((await refundEvent("refund.failed", payment, first)).status, 200); // frees 60%
  const second = (await json(await refund(payment.id, { amountCents: sixty }))).data; // takes 60%
  assert.equal(second.status, "processing");
  assert.equal((await refundEvent("refund.succeeded", payment, first)).status, 200); // the provider says the first happened after all
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "partially_refunded");
  // the second can no longer fit: its confirmation is rejected for a human to look at, and nothing is double-counted
  const late = await refundEvent("refund.succeeded", payment, second);
  assert.equal(late.status, 422);
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: second.id } })).status, "processing");
  const succeeded = (await t.db.refund.findMany({ where: { paymentId: payment.id, status: "succeeded" } })).reduce((n, r) => n + r.amountCents, 0);
  assert.ok(succeeded <= payment.amountCents);
  assert.equal(succeeded, sixty);
});

test("a provider that reports BOTH the refund and its cumulative total never creates a second ledger entry", async () => {
  const { orderId, payment } = await paidOrder(1);
  const cumulative = (id: string, refundedCents: number, currency = payment.currency) => webhook(fake.signEvent({ id, type: "payment.refunded", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency, refundedCents }));
  const view = (await json(await refund(payment.id, { amountCents: 2_000 }))).data;
  // the total arrives while our refund is still in flight: it is the same money, not new
  assert.equal((await json(await cumulative("evt-cum-1", 2_000))).outcome, "ignored");
  assert.equal(await t.db.refund.count(), 1);
  assert.equal((await refundEvent("refund.succeeded", payment, view)).status, 200);
  assert.equal((await json(await cumulative("evt-cum-2", 2_000))).outcome, "ignored"); // and again after completion
  assert.equal(await t.db.refund.count(), 1);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "partially_refunded");
  // a larger total adds exactly the difference, once
  assert.equal((await cumulative("evt-cum-3", 5_000)).status, 200);
  assert.equal((await cumulative("evt-cum-3", 5_000)).status, 200);
  const amounts = (await t.db.refund.findMany({ orderBy: { createdAt: "asc" } })).map((r) => [r.amountCents, r.status]);
  assert.deepEqual(amounts, [[2_000, "succeeded"], [3_000, "succeeded"]]);
  // currency and range are validated; nothing is written
  assert.equal((await cumulative("evt-cum-4", 6_000, "USD")).status, 422);
  assert.equal((await cumulative("evt-cum-5", payment.amountCents + 1)).status, 422);
  assert.equal(await t.db.refund.count(), 2);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("the customer is emailed only when the provider CONFIRMS a refund: once per refund, with the amount, never a key or provider id", async () => {
  const { alice, payment } = await paidOrder(2, "RM");
  const refundMails = () => t.db.emailOutbox.findMany({ where: { template: "refund_completed" }, orderBy: { createdAt: "asc" } });
  const order = await t.db.order.findUniqueOrThrow({ where: { id: payment.orderId } });

  const part = (await json(await refund(payment.id, { amountCents: 3_000 }))).data;
  assert.equal(part.status, "processing");
  assert.equal((await refundMails()).length, 0, "accepted is not confirmed: no email yet");
  await refundEvent("refund.succeeded", payment, part);
  await refundEvent("refund.succeeded", payment, part); // redelivered under a new event id
  let mails = await refundMails();
  assert.equal(mails.length, 1, "one email per refund, however often the confirmation arrives");
  const customer = await t.db.customer.findUniqueOrThrow({ where: { id: alice.id } });
  assert.deepEqual([mails[0].toEmail, mails[0].orderId, mails[0].dedupeKey], [customer.email, payment.orderId, `refund-completed:${part.id}`]);
  assert.match(mails[0].subject, new RegExp(order.orderNumber));
  assert.match(mails[0].textBody, /partial refund of [A-Z]{3} 30\.00/);
  assert.equal(/withdrawn/.test(mails[0].textBody), false, "a partial refund that leaves the keys says nothing about withdrawing them");

  const rest = (await json(await refund(payment.id, { amountCents: payment.amountCents - 3_000 }))).data;
  await refundEvent("refund.succeeded", payment, rest);
  mails = await refundMails();
  assert.equal(mails.length, 2);
  assert.match(mails[1].textBody, /licence keys for the refunded items have been withdrawn/);
  for (const m of mails) {
    const body = m.textBody + (m.htmlBody ?? "");
    assert.equal(/RM-KEY-/.test(body), false, "never a licence key");
    assert.equal(body.includes(part.providerRefundId) || body.includes(payment.providerPaymentId!), false, "never a provider id");
  }
});

test("a refund the provider refuses sends no 'refund complete' email", async () => {
  const { payment } = await paidOrder(1, "RF");
  const view = (await json(await refund(payment.id, { amountCents: payment.amountCents }))).data;
  await refundEvent("refund.failed", payment, view, { failureCode: "declined" });
  assert.equal(await t.db.emailOutbox.count({ where: { template: "refund_completed" } }), 0);
});
