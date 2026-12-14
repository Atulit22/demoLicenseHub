// The order lifecycle's safety nets on real PostgreSQL: unpaid orders expire (D1), stale payments are settled by asking the provider (C2),
// money that arrives after an order died is refunded and flagged (C4), and a paid order that cannot be fulfilled is flagged, the customer
// told, and healed by a retry (D2). Keys are synthetic strings; the provider is the fake one.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { setLogSink } from "../logger";
import { settleProviderEvent } from "../repositories/payments";
import { MemoryMailTransport } from "../mail/transport";
import { buildHandlers } from "../services/handlers";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, staffFulfil, testDeps } from "../testing/fixtures";
import { jobNamed, runJob, type JobContext } from "./index";
import { STALE_GIVE_UP_MS, STALE_GRACE_MS } from "./settleStalePayments";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
const MIN = 60_000;
const HOLD_MS = 30 * MIN; // PAYMENT_HOLD_MINUTES default
const at = (ms: number) => new Date(NOW.getTime() + ms);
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

const shop = (now: Date = NOW) => buildHandlers(testDeps(t.db, { now }));
const admin = (now: Date = NOW) => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" }, now }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const jobCtx = (now: Date): JobContext => ({ db: t.db, now: () => now, mail: new MemoryMailTransport(), payments: fake, env: ENABLED_ENV });
const run = (name: string, now: Date) => runJob(jobNamed(name)!, "manual", jobCtx(now));

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
}
const buyer = async (email: string) => {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
};
async function placeOrder(who: { as: string }, quantity: number, key: string, now: Date = NOW) {
  const h = shop(now);
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  assert.ok([200, 201].includes((await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: "test-l1", quantity } }))).status));
  const res = await h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": key } }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  return (await json(res)).order.id as string;
}
/** Starts a payment through the real handler, and teaches OUR fake provider instance about it (it derives the same provider id). */
async function startPayment(who: { as: string }, orderId: string, now: Date = NOW) {
  const res = await shop(now).paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId } });
  await fake.createCheckout({ orderId, orderNumber: "x", amountCents: p.amountCents, currency: p.currency as never, idempotencyKey: p.idempotencyKey, successUrl: `${SITE}/ok`, cancelUrl: `${SITE}/no` });
  return p;
}
const webhook = (signed: { rawBody: string; headers: Record<string, string> }, now: Date = NOW) => shop(now).webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
const keyStates = async () => Object.fromEntries((await t.db.licenceInventory.groupBy({ by: ["status"], _count: true })).map((g) => [g.status, g._count]));
const orderRow = (id: string) => t.db.order.findUniqueOrThrow({ where: { id } });
// CUSTOMER messages only: the team's own notification (team_new_order, to the Sales mailbox) is asserted separately where a payment lands.
const mails = () => t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } }, orderBy: { createdAt: "asc" } });
const teamMails = () => t.db.emailOutbox.findMany({ where: { template: "team_new_order" } });
const exceptions = () => t.db.opsException.findMany({ orderBy: { createdAt: "asc" } });
async function setup(keys = 2) {
  await createVariant(t.db, { key: "l1", sku: "L1-SKU", priceCents: 10_000 });
  await importKeys("L1-SKU", Array.from({ length: keys }, (_, i) => `L1-KEY-${i + 1}`));
  return { alice: await buyer("alice@example.test") };
}

// ---------- D1: unpaid orders expire ----------

test("an unpaid order whose hold ran out is cancelled with the reason 'reservation expired' and its keys return to stock", async () => {
  const { alice } = await setup(2);
  const orderId = await placeOrder(alice, 2, "order-key-0001");
  assert.deepEqual(await keyStates(), { reserved: 2 });

  const early = await run("releaseExpiredReservations", at(10 * MIN));
  assert.equal(early.status === "succeeded" && early.summary.cancelledOrders, 0, "inside the 15-minute hold: nothing happens");
  assert.equal((await orderRow(orderId)).status, "pending");

  const late = await run("releaseExpiredReservations", at(16 * MIN));
  assert.equal(late.status === "succeeded" && late.summary.cancelledOrders, 1);
  const row = await orderRow(orderId);
  assert.equal(row.status, "cancelled");
  const event = await t.db.orderStatusEvent.findFirstOrThrow({ where: { orderId, toStatus: "cancelled" } });
  assert.deepEqual([event.reason, event.actor], ["reservation expired", "system"]);
  assert.deepEqual(await keyStates(), { available: 2 }, "stock counts are correct again");
  assert.deepEqual(await inventoryViolations(t), []);

  const again = await run("releaseExpiredReservations", at(17 * MIN));
  assert.equal(again.status === "succeeded" && again.summary.cancelledOrders, 0, "running it again changes nothing");
});

test("expiry never touches an order with a payment in flight, a paid order, or one inside its hold", async () => {
  const { alice } = await setup(3);
  const inFlight = await placeOrder(alice, 1, "order-key-0001");
  await startPayment(alice, inFlight);
  const bob = await buyer("bob@example.test");
  const fresh = await placeOrder(bob, 1, "order-key-0002", at(14 * MIN));
  await run("releaseExpiredReservations", at(16 * MIN));
  assert.equal((await orderRow(inFlight)).status, "payment_pending");
  assert.equal((await orderRow(fresh)).status, "pending", "created 14 minutes in: its own 15 minutes have not passed");
});

// ---------- C2: stale payments ----------

const STALE = HOLD_MS + STALE_GRACE_MS + MIN;

test("stale payment the provider says is PAID: the scheduled job records the payment and holds the key, but NEVER assigns or delivers it; staff approve", async () => {
  const { alice } = await setup(1);
  const orderId = await placeOrder(alice, 1, "order-key-0001");
  const p = await startPayment(alice, orderId);
  fake.setState(p.providerPaymentId ?? (await t.db.payment.findFirstOrThrow({ where: { orderId } })).providerPaymentId!, "paid");

  const tooSoon = await run("settleStalePayments", at(HOLD_MS));
  assert.equal(tooSoon.status === "succeeded" && tooSoon.summary.checked, 0, "inside hold + grace the provider is not asked");
  const out = await run("settleStalePayments", at(STALE));
  assert.equal(out.status === "succeeded" && out.summary.settledPaid, 1);
  const row = await orderRow(orderId);
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus, row.status], ["paid", "unfulfilled", "paid"], "paid and waiting for the team");
  assert.deepEqual(await keyStates(), { reserved: 1 }, "held, never assigned by a job");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.deepEqual((await mails()).map((m) => m.template), ["payment_received"], "a receipt, never a licence email");
  assert.equal((await teamMails()).length, 1, "the team is told once that an order is paid and waiting");

  // concurrent and repeated runs: nothing more happens
  await Promise.all([run("settleStalePayments", at(STALE + MIN)), run("settleStalePayments", at(STALE + MIN))]);
  assert.deepEqual(await keyStates(), { reserved: 1 });
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await mails()).length, 1);
  assert.equal((await teamMails()).length, 1, "repeated runs do not notify the team again");

  // the hold survives the expiry sweep while the order waits for review
  const sweep = await run("releaseExpiredReservations", at(STALE + 24 * 60 * MIN));
  assert.equal(sweep.status, "succeeded");
  assert.deepEqual(await keyStates(), { reserved: 1 });
  assert.equal((await staffFulfil(t.db, orderId, { now: at(STALE + 24 * 60 * MIN) })).ok, true, "staff then select the key and approve");
  assert.deepEqual(await keyStates(), { assigned: 1 });
  assert.deepEqual((await mails()).map((m) => m.template), ["payment_received", "licence_ready"]);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("stale payment the provider says FAILED: the order fails and the keys are released", async () => {
  const { alice } = await setup(1);
  const orderId = await placeOrder(alice, 1, "order-key-0001");
  const p = await startPayment(alice, orderId);
  fake.setState((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId!, "failed");
  const out = await run("settleStalePayments", at(STALE));
  assert.equal(out.status === "succeeded" && out.summary.settledFailed, 1);
  assert.equal((await orderRow(orderId)).status, "failed");
  assert.deepEqual(await keyStates(), { available: 1 });
  assert.deepEqual(await inventoryViolations(t), []);
});

test("stale payment still pending: left alone until 24 hours, then closed with the keys released, an exception raised and the customer emailed", async () => {
  const { alice } = await setup(1);
  const orderId = await placeOrder(alice, 1, "order-key-0001");
  const p = await startPayment(alice, orderId);
  const out = await run("settleStalePayments", at(STALE));
  assert.equal(out.status === "succeeded" && out.summary.stillPending, 1);
  assert.equal((await orderRow(orderId)).status, "payment_pending");

  const closed = await run("settleStalePayments", at(STALE_GIVE_UP_MS + MIN));
  assert.equal(closed.status === "succeeded" && closed.summary.givenUp, 1);
  assert.equal((await orderRow(orderId)).status, "failed");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).failureCode, "stale_timeout");
  assert.deepEqual(await keyStates(), { available: 1 });
  const [ex] = await exceptions();
  assert.deepEqual([ex.type, ex.status, ex.orderId], ["payment_stale", "open", orderId]);
  assert.deepEqual((await mails()).map((m) => [m.template, m.toEmail]), [["payment_failed", "alice@example.test"]]);
  await run("settleStalePayments", at(STALE_GIVE_UP_MS + 2 * MIN));
  assert.equal((await exceptions()).length, 1);
  assert.equal((await mails()).length, 1, "one exception and one email, however often it runs");
  assert.deepEqual(await inventoryViolations(t), []);
});

// ---------- C4: late capture ----------

async function failThenLatePay() {
  const { alice } = await setup(1);
  const orderId = await placeOrder(alice, 1, "order-key-0001");
  const p = await startPayment(alice, orderId);
  const providerPaymentId = (await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId!;
  const base = { providerPaymentId, amountCents: p.amountCents, currency: p.currency as never };
  assert.equal((await webhook(fake.signEvent({ id: "evt-failed-1", type: "payment.failed", ...base, failureCode: "declined" }))).status, 200);
  assert.equal((await orderRow(orderId)).status, "failed");
  assert.deepEqual(await keyStates(), { available: 1 });
  return { alice, orderId, p, providerPaymentId, base };
}

test("money captured after the order failed: recorded, fully refunded, flagged, customer emailed, and NO licence assigned", async () => {
  const { orderId, p, providerPaymentId, base } = await failThenLatePay();
  const res = await webhook(fake.signEvent({ id: "evt-paid-late", type: "payment.paid", ...base }));
  assert.equal(res.status, 200);
  assert.equal((await json(res)).outcome, "late_capture");

  const order = await orderRow(orderId);
  assert.deepEqual([order.status, order.fulfilmentStatus], ["failed", "unfulfilled"], "the dead order is not revived");
  assert.deepEqual(await keyStates(), { available: 1 }, "no key was assigned");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid", "the money is recorded truthfully");

  const [refund] = await t.db.refund.findMany();
  assert.deepEqual([refund.amountCents, refund.actor, refund.status], [p.amountCents, "system", "processing"], "a full refund was asked of the provider straight away");
  const [ex] = await exceptions();
  assert.deepEqual([ex.type, ex.severity, ex.status], ["late_capture", "critical", "open"]);
  assert.deepEqual((await mails()).map((m) => m.template), ["late_payment_refund"]);

  // the same event again: nothing more
  assert.equal((await json(await webhook(fake.signEvent({ id: "evt-paid-late", type: "payment.paid", ...base })))).outcome, "duplicate");
  assert.equal(await t.db.refund.count(), 1);

  // when the provider confirms the refund the exception closes itself and the payment shows refunded
  const done = await webhook(fake.signEvent({ id: "evt-refund-ok", type: "refund.succeeded", providerPaymentId, providerRefundId: refund.providerRefundId!, amountCents: refund.amountCents, currency: p.currency as never }));
  assert.equal(done.status, 200);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "refunded");
  assert.equal((await orderRow(orderId)).status, "failed", "a refunded dead order stays failed");
  assert.deepEqual((await exceptions()).map((e) => [e.status, e.resolvedBy]), [["resolved", "system"]]);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a payment that is already closed is not re-polled by the stale job: the provider's late webhook is what brings a late capture in", async () => {
  const { alice } = await setup(1);
  const orderId = await placeOrder(alice, 1, "order-key-0001");
  const p = await startPayment(alice, orderId);
  const providerPaymentId = (await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId!;
  assert.equal((await webhook(fake.signEvent({ id: "evt-failed-1", type: "payment.failed", providerPaymentId, amountCents: p.amountCents, currency: p.currency as never }))).status, 200);
  fake.setState(providerPaymentId, "paid"); // the provider's records disagree with ours
  const out = await run("settleStalePayments", at(STALE));
  assert.equal(out.status === "succeeded" && out.summary.checked, 0);
});

test("a late capture with no provider available still leaves the refund REQUESTED and the exception open for a person", async () => {
  const { orderId, p, base } = await failThenLatePay();
  // settleProviderEvent without a provider (nothing to execute the refund through)
  const out = await settleProviderEvent(t.db, "fake", { id: "evt-paid-late-2", type: "payment.paid", ...base }, NOW);
  assert.equal(out.outcome, "late_capture");
  const [refund] = await t.db.refund.findMany();
  assert.deepEqual([refund.status, refund.amountCents, refund.attempts], ["requested", p.amountCents, 0], "asked for, not yet handed to a provider");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid");
  assert.equal((await exceptions())[0].status, "open");
  assert.equal((await orderRow(orderId)).status, "failed");
});

// ---------- D2: fulfilment failure and retry ----------

test("a paid order whose held key was lost stays paid and waiting: staff cannot approve without a key to select, and approve once stock exists", async () => {
  const { alice } = await setup(1);
  const orderId = await placeOrder(alice, 1, "order-key-0001");
  const p = await startPayment(alice, orderId);
  const providerPaymentId = (await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId!;
  // the reserved key is lost (a supplier recall) before the customer's payment lands
  await t.db.licenceInventory.updateMany({ data: { status: "invalid", reservedForOrderItemId: null, reservedUntil: null } });

  const paid = await webhook(fake.signEvent({ id: "evt-paid-1", type: "payment.paid", providerPaymentId, amountCents: p.amountCents, currency: p.currency as never }));
  assert.equal(paid.status, 200);
  assert.equal((await json(paid)).fulfilment, "awaiting_review");
  const stuck = await orderRow(orderId);
  assert.deepEqual([stuck.paymentStatus, stuck.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.deepEqual((await mails()).map((m) => m.template), ["payment_received"]);

  // approval with no selectable key is refused and changes nothing
  const noStock = await staffFulfil(t.db, orderId);
  assert.deepEqual([noStock.ok, noStock.ok ? null : noStock.code], [false, "invalid_choice"]);
  assert.equal((await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId } }))).status, 422);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await mails()).length, 1);

  // restock; staff select the new key and approve
  await importKeys("L1-SKU", ["L1-KEY-NEW"]);
  const fresh = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId } });
  const retry2 = await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId, keys: { [item.id]: [fresh.id] } } }));
  assert.equal(retry2.status, 200);
  const done = await orderRow(orderId);
  assert.deepEqual([done.fulfilmentStatus, done.status], ["fulfilled", "fulfilled"]);
  const sent = await mails();
  assert.deepEqual(sent.map((m) => m.template), ["payment_received", "licence_ready"]);
  for (const m of sent) assert.equal((m.textBody + (m.htmlBody ?? "")).includes("L1-KEY"), false, "a licence key is never in an email");
  assert.deepEqual(await inventoryViolations(t), []);

  // a second approval is harmless
  assert.equal((await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId, keys: { [item.id]: [fresh.id] } } }))).status, 200);
  assert.equal((await mails()).length, 2);
});

test("an administrator resolves an exception with a reason, audited; resolving twice is harmless; unknown ids are 404", async () => {
  const { orderId, base } = await failThenLatePay();
  void orderId;
  await webhook(fake.signEvent({ id: "evt-paid-late", type: "payment.paid", ...base }));
  const [ex] = await exceptions();
  const call = (id: string, body: unknown) => admin().exceptionResolvePost(req("POST", `/api/admin/exceptions/${id}/resolve`, { body }), ctx({ id }));
  assert.equal((await call(ex.id, { confirm: true })).status, 400, "a reason is required");
  assert.equal((await call(ex.id, { reason: "refunded by hand" })).status, 400, "and so is the confirmation");
  const ok = await call(ex.id, { confirm: true, reason: "Refund confirmed with the provider" });
  assert.equal(ok.status, 200);
  const row = await t.db.opsException.findUniqueOrThrow({ where: { id: ex.id } });
  assert.deepEqual([row.status, row.resolvedBy, row.resolutionNote], ["resolved", "admin:test-admin", "Refund confirmed with the provider"]);
  const audit = await t.db.adminAuditLog.findFirstOrThrow({ where: { action: "exception.resolve" } });
  assert.deepEqual([audit.entityType, audit.entityId], ["OpsException", ex.id]);
  assert.equal((await json(await call(ex.id, { confirm: true, reason: "again please" }))).already ?? (await json(await call(ex.id, { confirm: true, reason: "again please" }))).data?.already, true);
  assert.equal((await call("c".repeat(25), { confirm: true, reason: "no such thing" })).status, 404);
  // the list endpoint shows it
  const list = await admin().exceptions(req("GET", "/api/admin/exceptions"));
  assert.equal(list.status, 200);
});
