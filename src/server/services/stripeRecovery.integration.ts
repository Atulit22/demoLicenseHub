// Recovery when Stripe created a Checkout Session but Tresbizz did not store its id (a crash or database error between the two steps, or an
// ambiguous provider timeout). Stripe is stubbed at fetch (no network, no keys); webhooks are signed as Stripe signs them. Runs on an
// isolated PostgreSQL created by src/server/testing/testdb.ts. A stub is NOT a real Stripe test-mode run.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";
import { createStripeProvider } from "../commerce/providers/stripe";
import { unconfiguredPaymentProvider } from "../commerce/payment";
import { settleStalePayments } from "../jobs/settleStalePayments";
import { MemoryMailTransport } from "../mail/transport";
import { ensureProviderReference, processProviderEvent } from "../repositories/payments";
import { executeRefund, SYSTEM_ACTOR } from "../repositories/refunds";

const WHSEC = "whsec_recovery_test";
const ENV = { ...ENABLED_ENV, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "sk_test_recovery", PAYMENT_WEBHOOK_SECRET: WHSEC };

let t: TestDatabase;
const realFetch = globalThis.fetch;
let stripeMode: "ok" | "timeout" | "http500" = "ok";
/** How the stubbed Stripe answers POST /refunds: accepted and paid out, accepted but pending, refused (4xx), or no answer (timeout). */
let refundMode: "succeeded" | "pending" | "rejected" | "timeout" = "succeeded";
/** A refund Stripe already holds for this payment (what Stripe's list returns), and how many POST /refunds requests were actually sent. */
let existingRefund: { id: string; status: string; metadata: Record<string, string> } | null = null;
let refundPosts = 0;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await t.sql(`DROP TRIGGER IF EXISTS fail_attach ON "Payment"; DROP FUNCTION IF EXISTS fail_attach(); DROP TRIGGER IF EXISTS fail_settle ON "Payment"; DROP FUNCTION IF EXISTS fail_settle()`);
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  stripeMode = "ok";
  refundMode = "succeeded";
  existingRefund = null;
  refundPosts = 0;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith("https://api.stripe.com/")) return realFetch(url, init);
    if (u.includes("/v1/checkout/sessions/")) return Response.json({ id: decodeURIComponent(u.split("/").pop()!), object: "checkout.session", status: "complete", payment_status: "paid", amount_total: 12_500, currency: "eur", payment_intent: "pi_test_1" });
    if (u.includes("/v1/refunds") && init?.method !== "POST") return Response.json({ data: existingRefund ? [existingRefund] : [] });
    if (u.endsWith("/v1/refunds") && init?.method === "POST") {
      refundPosts++;
      if (refundMode === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      if (refundMode === "rejected") return Response.json({ error: { code: "charge_already_refunded" } }, { status: 400 });
      return Response.json({ id: "re_test_1", status: refundMode === "succeeded" ? "succeeded" : "pending" });
    }
    if (u.endsWith("/checkout/sessions") && init?.method === "POST") {
      if (stripeMode === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      if (stripeMode === "http500") return Response.json({}, { status: 500 });
      const key = (init.headers as Record<string, string>)["Idempotency-Key"];
      return Response.json({ id: `cs_test_${key}`, url: `https://checkout.stripe.com/c/pay/cs_test_${key}` });
    }
    return Response.json({ error: { code: "resource_missing" } }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENV }));
const admin = () => buildAdminApi(testDeps(t.db, { env: ENV, session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
function webhook(event: unknown, secret = WHSEC) {
  const raw = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex")}`;
  return shop().webhook(new Request(`${SITE}/api/payments/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: raw }), { params: Promise.resolve({ provider: "stripe" }) });
}

/** A customer with a pending order (one key, 12 500 cents with tax). Returns the order and customer session. */
async function orderReady(sku = "K1", stock = 1) {
  await createVariant(t.db, { key: sku.toLowerCase(), sku: `${sku}-SKU`, priceCents: 10_000 });
  const csv = ["product,license_key,region", ...Array.from({ length: stock }, (_, i) => `${sku}-SKU,${sku}-KEY-${i},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  const id = await createCustomer(t.db, `${sku.toLowerCase()}@example.test`);
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: `test-${sku.toLowerCase()}`, quantity: 1 } }));
  const order = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  return { order, as };
}
const payReq = (orderId: string, as: string, key = "pay-key-0001") => req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": key } });
/** The Checkout Session object as Stripe sends it in an event: it carries back the metadata the checkout was created with. */
const session = (id: string, metadata: Record<string, string> | undefined, over: Record<string, unknown> = {}) => ({ id, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid", ...(metadata ? { metadata } : {}), ...over });
const completed = (evtId: string, s: unknown) => ({ id: evtId, type: "checkout.session.completed", data: { object: s } });

test("REPRODUCTION: a payment whose session id was never stored is paid at Stripe; the webhook must still settle it", async () => {
  const { order, as } = await orderReady();
  const pay = await shop().paymentsPost(payReq(order.id, as));
  assert.equal(pay.status, 201);
  const p = await t.db.payment.findFirstOrThrow();
  const cs = p.providerPaymentId!;
  // The crash window: Stripe has the session, Tresbizz has no reference to it.
  await t.sql(`UPDATE "Payment" SET "providerPaymentId" = NULL WHERE id = $1`, [p.id]);

  const res = await webhook(completed("evt_r1", session(cs, { orderId: order.id, paymentId: p.id })));
  assert.equal(res.status, 200, `webhook answered ${res.status} ${JSON.stringify(await json(res))}`);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
});

async function started() {
  const { order, as } = await orderReady();
  assert.equal((await shop().paymentsPost(payReq(order.id, as))).status, 201);
  const p = await t.db.payment.findFirstOrThrow();
  return { order, as, p, cs: p.providerPaymentId! };
}
const lose = (id: string) => t.sql(`UPDATE "Payment" SET "providerPaymentId" = NULL WHERE id = $1`, [id]);
const exceptions = (type: string) => t.db.opsException.findMany({ where: { type } });

test("the checkout request carries the payment attempt id to Stripe as metadata", async () => {
  const bodies: string[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL, i?: RequestInit) => (String(u).endsWith("/checkout/sessions") && bodies.push(String(i?.body)), inner(u, i))) as typeof fetch;
  const { p, order } = await started();
  const q = new URLSearchParams(bodies[0]);
  assert.equal(q.get("metadata[paymentId]"), p.id);
  assert.equal(q.get("payment_intent_data[metadata][paymentId]"), p.id);
  assert.equal(q.get("metadata[orderId]"), order.id);
});

test("recovery: the reference is attached exactly once, the order is paid once and nothing is delivered, a duplicate and a concurrent pair change nothing", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const evt = completed("evt_a", session(cs, { orderId: order.id, paymentId: p.id }));
  const [a, b] = await Promise.all([webhook(evt), webhook(completed("evt_b", session(cs, { orderId: order.id, paymentId: p.id })))]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId, cs);
  assert.equal(await t.db.invoice.count(), 1);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "assigned" } }), 0); // payment delivers nothing
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await json(await webhook(evt))).outcome, "duplicate");
  assert.equal(await t.db.invoice.count(), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("an expired session with no stored reference fails the payment and returns the key", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const res = await webhook({ id: "evt_e", type: "checkout.session.expired", data: { object: session(cs, { orderId: order.id, paymentId: p.id }, { status: "expired", payment_status: "unpaid" }) } });
  assert.equal(res.status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.status, row.paymentStatus], ["failed", "failed"]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1);
});

test("forged or inconsistent correlation attaches nothing: wrong order, wrong amount, wrong currency, unknown attempt", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const cases: [string, Record<string, unknown>, Record<string, string>][] = [
    ["wrong order", {}, { orderId: "some-other-order", paymentId: p.id }],
    ["wrong amount", { amount_total: 1 }, { orderId: order.id, paymentId: p.id }],
    ["wrong currency", { currency: "usd" }, { orderId: order.id, paymentId: p.id }],
  ];
  for (const [i, [name, over, md]] of cases.entries()) assert.equal((await webhook(completed(`evt_f${i}`, session(cs, md, over)))).status, 422, name);
  assert.equal((await webhook(completed("evt_f9", session(cs, { orderId: order.id, paymentId: "no-such-payment" })))).status, 404);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId, null);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "pending");
  assert.equal((await exceptions("payment_reference_unmatched")).length, 3, "each rejected signed event is put in front of a person once");
  assert.equal((await webhook(completed("evt_noref", session(cs, undefined)))).status, 404, "an event with no attempt id is not guessed at");
});

test("a conflicting stored reference is never overwritten; a session held by another payment is never attached twice", async () => {
  const { order, p, cs } = await started();
  await t.sql(`UPDATE "Payment" SET "providerPaymentId" = 'cs_test_other' WHERE id = $1`, [p.id]);
  assert.equal((await webhook(completed("evt_c1", session(cs, { orderId: order.id, paymentId: p.id })))).status, 422);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId, "cs_test_other");
  // The same session id is already held by payment p; an event naming a different attempt for it is refused.
  await t.sql(`UPDATE "Payment" SET "providerPaymentId" = $2 WHERE id = $1`, [p.id, cs]);
  assert.equal((await webhook(completed("evt_c2", session(cs, { orderId: order.id, paymentId: "another-attempt" })))).status, 422);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId, cs);
  assert.equal(await t.db.payment.count({ where: { providerPaymentId: cs } }), 1);
});

test("late payment: the attempt was closed after an ambiguous timeout, then the session was paid; the webhook refunds it, no key is assigned", async () => {
  const { order, as } = await orderReady();
  stripeMode = "timeout";
  const pay = await shop().paymentsPost(payReq(order.id, as));
  assert.equal(pay.status, 502);
  const p = await t.db.payment.findFirstOrThrow();
  assert.deepEqual([p.status, p.providerPaymentId], ["failed", null]);
  assert.equal((await exceptions("payment_start_unknown")).length, 1, "an unknown provider outcome is visible to a person");
  // Stripe did create the session and the customer paid it somehow: its signed event names the attempt.
  const evt = completed("evt_late", session("cs_test_late", { orderId: order.id, paymentId: p.id }));
  const res = await webhook(evt);
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  assert.equal((await json(res)).outcome, "late_capture");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId, "cs_test_late");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal(await t.db.invoice.count(), 0);
  assert.equal(await t.db.refund.count({ where: { paymentId: p.id } }), 1, "one refund requested, not two");
  assert.equal((await exceptions("late_capture")).length, 1);
  assert.equal((await json(await webhook(evt))).outcome, "duplicate");
  assert.equal(await t.db.refund.count({ where: { paymentId: p.id } }), 1);
});

test("a provider 5xx is also an unknown outcome and is raised", async () => {
  const { order, as } = await orderReady();
  stripeMode = "http500";
  assert.equal((await shop().paymentsPost(payReq(order.id, as))).status, 502);
  assert.equal((await exceptions("payment_start_unknown")).length, 1);
});

test("attachment FAILS (database error): no success response, payment stays pending, a person is told, the webhook then recovers it", async () => {
  const { order, as } = await orderReady();
  await t.sql(`CREATE FUNCTION fail_attach() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected attach failure'; END $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER fail_attach BEFORE UPDATE OF "providerPaymentId" ON "Payment" FOR EACH ROW WHEN (OLD."providerPaymentId" IS NULL AND NEW."providerPaymentId" IS NOT NULL) EXECUTE FUNCTION fail_attach()`);
  const pay = await shop().paymentsPost(payReq(order.id, as));
  assert.equal(pay.status, 502, "never a successful checkout response");
  assert.equal((await json(pay)).redirectUrl, undefined);
  const p = await t.db.payment.findFirstOrThrow();
  assert.deepEqual([p.status, p.providerPaymentId], ["pending", null], "not failed: the session may exist and be payable");
  assert.equal((await exceptions("payment_reference_unsaved")).length, 1);
  await t.sql(`DROP TRIGGER fail_attach ON "Payment"`);
  const res = await webhook(completed("evt_after", session(`cs_test_${order.id}:pay-key-0001`, { orderId: order.id, paymentId: p.id })));
  assert.equal(res.status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
});

test("attachment returns 'conflict' (the session id is already on another payment): no success response, nothing overwritten, a person is told", async () => {
  const a = await orderReady("A1");
  const b = await orderReady("B1");
  const taken = `cs_test_${a.order.id}:pay-key-0001`;
  await t.sql(`INSERT INTO "Payment" (id, "orderId", provider, "providerPaymentId", "idempotencyKey", "amountCents", currency, status, "updatedAt") VALUES ('squatter', $1, 'stripe', $2, 'squat-key', 12500, 'EUR', 'failed', now())`, [b.order.id, taken]);
  const pay = await shop().paymentsPost(payReq(a.order.id, a.as));
  assert.equal(pay.status, 502);
  assert.equal((await t.db.payment.findFirstOrThrow({ where: { orderId: a.order.id } })).providerPaymentId, null);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: "squatter" } })).providerPaymentId, taken);
  assert.equal((await exceptions("payment_reference_unsaved")).length, 1);
});

test("ordinary path is unchanged: normal checkout stores the reference, pays and waits for staff; a healthy payment raises nothing", async () => {
  const { order, p, cs } = await started();
  assert.match(cs, /^cs_test_/);
  assert.equal((await webhook(completed("evt_ok", session(cs, { orderId: order.id, paymentId: p.id })))).status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal(await t.db.opsException.count(), 0);
});

// ---------- verified events for unknown attempts, missing and conflicting metadata ----------

test("unknown attempt: a verified PAID event naming a payment that does not exist is retryable (404), raises ONE critical exception, and copies no id into its order/payment columns", async () => {
  const { order } = await started();
  const huge = `x"'\`;DROP TABLE "Payment";--${"A".repeat(5000)}`;
  const evt = (id: string) => completed(id, session("cs_test_unknown", { orderId: huge, paymentId: huge }));
  assert.equal((await webhook(evt("evt_u1"))).status, 404, "retryable, as before");
  assert.equal((await webhook(evt("evt_u1"))).status, 404, "redelivery of the same event");
  assert.equal((await webhook(evt("evt_u2"))).status, 404, "a different event for the same session");
  const rows = await exceptions("payment_unmatched");
  assert.equal(rows.length, 1, "deduplicated per provider session, not per delivery");
  const [row] = rows;
  assert.equal(row.severity, "critical");
  assert.deepEqual([row.orderId, row.paymentId], [null, null], "nothing from the event is trusted as a pointer to our rows");
  const detail = row.detail as Record<string, unknown>;
  assert.ok(String(detail.claimedPaymentId).length <= 120 && String(detail.claimedOrderId).length <= 120, "claims are bounded");
  assert.equal(detail.providerPaymentId, "cs_test_unknown");
  assert.equal(await t.db.payment.count(), 1, "no payment was created or altered");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "pending");
  assert.equal(await t.db.paymentWebhookEvent.count(), 0, "not recorded as processed: the provider's retry can still succeed");
});

test("unknown attempt: events that are not money (expired, pending) are retryable but raise nothing", async () => {
  await started();
  const md = { orderId: "nope", paymentId: "nope" };
  assert.equal((await webhook({ id: "evt_x1", type: "checkout.session.expired", data: { object: session("cs_test_unknown", md, { status: "expired", payment_status: "unpaid" }) } })).status, 404);
  assert.equal((await webhook(completed("evt_x2", session("cs_test_unknown", md, { payment_status: "unpaid" })))).status, 404);
  assert.equal(await t.db.opsException.count(), 0);
});

test("missing or partial metadata (a session created before the attempt id was sent): retryable, one exception, resolved by a later attachment", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const evt = completed("evt_legacy", session(cs, undefined));
  assert.equal((await webhook(evt)).status, 404);
  assert.equal((await webhook(completed("evt_legacy2", session(cs, { orderId: order.id })))).status, 404, "partial metadata gives no claim either");
  const [open] = await exceptions("payment_unmatched");
  assert.equal((await exceptions("payment_unmatched")).length, 1);
  assert.equal(open.status, "open");
  assert.equal((open.detail as Record<string, unknown>).event, "names no payment attempt");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "pending", "never guessed from the order id alone");

  // The reference is stored later (the checkout request's own attach succeeding, or an operator-run repair): Stripe's retry now resolves it.
  assert.equal(await ensureProviderReference(t.db, p.id, "stripe", cs), "attached");
  assert.equal(await ensureProviderReference(t.db, p.id, "stripe", cs), "already", "idempotent");
  assert.equal(await ensureProviderReference(t.db, p.id, "stripe", "cs_test_different"), "conflict", "never overwritten");
  assert.equal((await webhook(evt)).status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal((await t.db.opsException.findUniqueOrThrow({ where: { id: open.id } })).status, "resolved", "the exception closes itself");
});

test("conflicting metadata: exception columns hold only what the database verified, the event's claims stay in detail", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  assert.equal((await webhook(completed("evt_k1", session(cs, { orderId: "forged-order", paymentId: p.id })))).status, 422);
  const [row] = await exceptions("payment_reference_unmatched");
  assert.deepEqual([row.orderId, row.paymentId], [order.id, p.id], "the real attempt, from the database");
  assert.equal((row.detail as Record<string, unknown>).claimedOrderId, "forged-order");
  assert.equal((await webhook(completed("evt_k1", session(cs, { orderId: "forged-order", paymentId: p.id })))).status, 422);
  assert.equal((await exceptions("payment_reference_unmatched")).length, 1, "the same event is not raised twice");
});

// ---------- late capture: a refund is only REQUESTED until the provider confirms it ----------

const lateEvent = (paymentId: string, orderId: string) => completed("evt_late", session("cs_test_late", { orderId, paymentId }));
/** A closed attempt (ambiguous timeout at checkout creation), then Stripe reports the session as paid. */
async function closedAttempt() {
  const { order, as } = await orderReady();
  stripeMode = "timeout";
  assert.equal((await shop().paymentsPost(payReq(order.id, as))).status, 502);
  stripeMode = "ok";
  const p = await t.db.payment.findFirstOrThrow();
  return { order, p };
}
const refundOf = (paymentId: string) => t.db.refund.findFirstOrThrow({ where: { paymentId } });
const lateMail = async () => (await t.db.emailOutbox.findMany({ where: { template: "late_payment_refund" } })).map((m) => m.textBody).join("\n");
const NO_CLAIM = /has been refunded|have refunded|refund (is|has been) (complete|completed|issued)|we are refunding/i;

test("late capture, refund REQUESTED only (nothing handed to the provider): wording says requested, never that money was returned", async () => {
  const { order, p } = await closedAttempt();
  const out = await processProviderEvent(t.db, "stripe", { id: "evt_late", type: "payment.paid", providerPaymentId: "cs_test_late", amountCents: 12_500, currency: "EUR", paymentRef: { paymentId: p.id, orderId: order.id } }, NOW);
  assert.equal(out.outcome, "late_capture");
  const refund = await refundOf(p.id);
  assert.equal(refund.status, "requested");
  const [exc] = await exceptions("late_capture");
  assert.equal(exc.status, "open");
  assert.match(exc.summary, /REQUESTED, not completed/);
  assert.doesNotMatch(exc.summary, NO_CLAIM);
  const mail = await lateMail();
  assert.match(mail, /not yet a confirmation/);
  assert.doesNotMatch(mail, NO_CLAIM);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid", "the money has not been returned");
});

test("late capture, provider CONFIRMS at once (succeeded): only then is it refunded and the exception closed", async () => {
  const { order, p } = await closedAttempt();
  refundMode = "succeeded";
  assert.equal((await json(await webhook(lateEvent(p.id, order.id)))).outcome, "late_capture");
  assert.equal((await refundOf(p.id)).status, "succeeded");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "refunded");
  assert.equal((await exceptions("late_capture"))[0].status, "resolved");
  assert.equal((await exceptions("late_capture_refund_failed")).length, 0);
  assert.equal(await t.db.licenceAssignment.count(), 0);
});

test("late capture, provider ACCEPTED but not confirmed (pending): still open and not refunded until the refund webhook arrives", async () => {
  const { order, p } = await closedAttempt();
  refundMode = "pending";
  await webhook(lateEvent(p.id, order.id));
  const refund = await refundOf(p.id);
  assert.deepEqual([refund.status, refund.providerRefundId], ["processing", "re_test_1"]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid", "not refunded yet");
  assert.equal((await exceptions("late_capture"))[0].status, "open");
  assert.equal((await exceptions("late_capture_refund_failed")).length, 0, "in flight is not a failure");

  const confirm = await webhook({ id: "evt_refund_ok", type: "refund.updated", data: { object: { id: "re_test_1", amount: 12_500, currency: "eur", status: "succeeded", metadata: { checkout_session: "cs_test_late" } } } });
  assert.equal(confirm.status, 200, JSON.stringify(await json(confirm)));
  assert.equal((await refundOf(p.id)).status, "succeeded");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "refunded");
  assert.equal((await exceptions("late_capture"))[0].status, "resolved");
});

test("late capture, provider REFUSES the refund: failure is raised, the payment stays paid, nothing claims a refund", async () => {
  const { order, p } = await closedAttempt();
  refundMode = "rejected";
  await webhook(lateEvent(p.id, order.id));
  const refund = await refundOf(p.id);
  assert.deepEqual([refund.status, refund.failureCode, refund.providerStatus], ["failed", "provider_rejected", "rejected"]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid");
  const [fail] = await exceptions("late_capture_refund_failed");
  assert.equal(fail.severity, "critical");
  assert.match(fail.summary, /REFUSED the refund \(provider_rejected\)/);
  assert.match(fail.summary, /Check this payment at Stripe first/);
  assert.equal((await exceptions("late_capture"))[0].status, "open");
  assert.doesNotMatch(`${fail.summary} ${(await exceptions("late_capture"))[0].summary}`, NO_CLAIM);
});

test("late capture, UNKNOWN outcome (timeout): flagged as possibly refunded, blocks a second refund, and a confirmed retry closes both exceptions", async () => {
  const { order, p } = await closedAttempt();
  refundMode = "timeout";
  await webhook(lateEvent(p.id, order.id));
  const refund = await refundOf(p.id);
  assert.deepEqual([refund.status, refund.providerStatus], ["failed", "unknown"]);
  const [fail] = await exceptions("late_capture_refund_failed");
  assert.match(fail.summary, /MAY ALREADY HAVE BEEN REFUNDED/);
  assert.match(fail.summary, /FIRST open this payment at Stripe/);
  assert.match(fail.summary, /do NOT refund again by hand/);
  assert.match(fail.summary, /24-hour idempotency window/);
  assert.doesNotMatch(fail.summary, NO_CLAIM);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid", "Tresbizz does not claim it was returned");

  // Retried with the SAME refund id (the provider-side idempotency key), as the admin retry does.
  refundMode = "succeeded";
  const provider = createStripeProvider({ secretKey: "sk_test_recovery", webhookSecret: WHSEC });
  const retry = await executeRefund(t.db, refund.id, provider, SYSTEM_ACTOR, new Date());
  assert.ok(retry.ok && retry.refund.status === "succeeded");
  assert.equal(await t.db.refund.count({ where: { paymentId: p.id } }), 1, "one refund row, never a second");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "refunded");
  assert.deepEqual((await t.db.opsException.findMany({ where: { type: { in: ["late_capture", "late_capture_refund_failed"] } } })).map((e) => e.status), ["resolved", "resolved"]);
});

// ---------- a payment with no provider reference cannot silently age out ----------

test("stale job: a payment with no provider reference is raised at once (critical, once), then closed after 24h with a critical exception; a later verified event closes the first", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const job = (hours: number) => settleStalePayments({ db: t.db, now: () => new Date(NOW.getTime() + hours * 3_600_000), mail: new MemoryMailTransport(), payments: unconfiguredPaymentProvider, env: ENV });

  const first = await job(1);
  assert.equal(first.missingReference, 1);
  assert.equal(first.stillPending, 1);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "pending", "not closed before 24h");
  await job(1);
  const missing = await exceptions("payment_reference_missing");
  assert.equal(missing.length, 1, "one exception per payment, however often the job runs");
  assert.deepEqual([missing[0].severity, missing[0].status, missing[0].paymentId, missing[0].orderId], ["critical", "open", p.id, order.id]);
  assert.match(missing[0].summary, /Do not assume nothing was charged/);

  const last = await job(25);
  assert.equal(last.givenUp, 1);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "failed");
  const [stale] = await exceptions("payment_stale");
  assert.equal(stale.severity, "critical");
  assert.equal((stale.detail as Record<string, unknown>).providerReferenceStored, false);
  assert.equal((await exceptions("payment_reference_missing"))[0].status, "open", "closing the payment does not close the question");

  // Stripe's own retry finally delivers the paid event with the attempt id: reference recovered, money refunded as a late capture, exception closed.
  refundMode = "pending";
  assert.equal((await json(await webhook(lateEvent(p.id, order.id)))).outcome, "late_capture");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).providerPaymentId, "cs_test_late");
  assert.equal((await exceptions("payment_reference_missing"))[0].status, "resolved");
  void cs;
});

// ---------- refund accepted as pending, then failed ----------

test("late capture: Stripe ACCEPTS the refund as pending, then a verified refund.failed arrives: ledger failed, payment still paid, operator alerted, nothing claims a refund; a confirmed retry closes it", async () => {
  const { order, p } = await closedAttempt();
  refundMode = "pending";
  await webhook(lateEvent(p.id, order.id));
  const accepted = await refundOf(p.id);
  assert.deepEqual([accepted.status, accepted.providerRefundId], ["processing", "re_test_1"]);
  assert.equal((await exceptions("late_capture_refund_failed")).length, 0, "pending is not yet a failure");

  const failedEvt = { id: "evt_refund_failed", type: "refund.failed", data: { object: { id: "re_test_1", amount: 12_500, currency: "eur", status: "failed", failure_reason: "expired_or_canceled_card", metadata: { checkout_session: "cs_test_late" } } } };
  const res = await webhook(failedEvt);
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  assert.equal((await json(res)).outcome, "applied");

  // ledger and money
  const refund = await refundOf(p.id);
  assert.deepEqual([refund.status, refund.providerStatus, refund.failureCode, refund.providerRefundId], ["failed", "failed", "expired_or_canceled_card", "re_test_1"]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "paid", "the money has NOT been returned");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "failed");
  assert.equal(await t.db.refund.count({ where: { paymentId: p.id } }), 1);

  // operators: the late capture is still open and the failure is raised, critical and explicit (payment_start_unknown is the earlier timeout)
  const all = await t.db.opsException.findMany({ orderBy: { type: "asc" } });
  assert.deepEqual(all.map((e) => [e.type, e.status]), [["late_capture", "open"], ["late_capture_refund_failed", "open"], ["payment_start_unknown", "open"]]);
  const fail = all.find((e) => e.type === "late_capture_refund_failed")!;
  assert.equal(fail.severity, "critical");
  assert.deepEqual([fail.orderId, fail.paymentId], [order.id, p.id]);
  assert.match(fail.summary, /FAILED \(expired_or_canceled_card\)/);
  assert.match(fail.summary, /NOT been refunded/);
  for (const e of all) assert.doesNotMatch(e.summary, NO_CLAIM, `${e.type} must not claim a refund`);

  // customer messages: one email, written before any of this, claims nothing
  const mails = await t.db.emailOutbox.findMany();
  assert.deepEqual(mails.map((m) => m.template), ["late_payment_refund"]);
  assert.doesNotMatch(mails[0].textBody, NO_CLAIM);

  // a redelivery changes nothing and raises nothing more
  assert.equal((await json(await webhook(failedEvt))).outcome, "duplicate");
  assert.equal((await exceptions("late_capture_refund_failed")).length, 1);

  // the same refund id is retried and Stripe confirms: ledger, payment and both exceptions are consistent
  refundMode = "succeeded";
  const provider = createStripeProvider({ secretKey: "sk_test_recovery", webhookSecret: WHSEC });
  const retry = await executeRefund(t.db, refund.id, provider, SYSTEM_ACTOR, NOW);
  assert.ok(retry.ok && retry.refund.status === "succeeded");
  assert.equal(await t.db.refund.count({ where: { paymentId: p.id } }), 1);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "refunded");
  assert.deepEqual((await t.db.opsException.findMany({ where: { type: { in: ["late_capture", "late_capture_refund_failed"] } }, orderBy: { type: "asc" } })).map((e) => e.status), ["resolved", "resolved"]);
});

test("late capture, unknown outcome where Stripe DID create the refund: the retry finds it by the refund id and sends no second request", async () => {
  const { order, p } = await closedAttempt();
  refundMode = "timeout";
  await webhook(lateEvent(p.id, order.id));
  const refund = await refundOf(p.id);
  assert.deepEqual([refund.status, refund.providerStatus], ["failed", "unknown"]);
  assert.equal(refundPosts, 1);

  // Stripe in fact refunded it (and the idempotency key may be long gone): the refund carries this refund's id in its metadata.
  existingRefund = { id: "re_existing", status: "succeeded", metadata: { licensehub_refund_id: refund.id, checkout_session: "cs_test_late" } };
  refundMode = "succeeded"; // a second POST would have succeeded and refunded twice
  const provider = createStripeProvider({ secretKey: "sk_test_recovery", webhookSecret: WHSEC });
  const retry = await executeRefund(t.db, refund.id, provider, SYSTEM_ACTOR, NOW);
  assert.ok(retry.ok && retry.refund.status === "succeeded");
  assert.equal(refundPosts, 1, "no second refund request was sent");
  assert.equal((await refundOf(p.id)).providerRefundId, "re_existing", "the ledger now points at the refund Stripe holds");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "refunded");
});

// ---------- payment_unmatched closes only when the paid event is settled ----------

test("payment_unmatched survives a matched reference whose settlement is REJECTED, makes the rejection visible, and closes only when the paid event is applied", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const wrong = completed("evt_wrong_amount", session(cs, undefined, { amount_total: 1 }));
  assert.equal((await webhook(wrong)).status, 404);
  const [open] = await exceptions("payment_unmatched");
  assert.equal(open.status, "open");

  assert.equal(await ensureProviderReference(t.db, p.id, "stripe", cs), "attached");
  assert.equal((await webhook(wrong)).status, 422, "the reference is matched now, but the amount is not");
  assert.equal((await t.db.opsException.findUniqueOrThrow({ where: { id: open.id } })).status, "open", "holding the reference is not settlement");
  const [rejected] = await exceptions("payment_event_rejected");
  assert.deepEqual([rejected.severity, rejected.status, rejected.paymentId, rejected.orderId], ["critical", "open", p.id, order.id]);
  assert.match(rejected.summary, /Nothing was changed, so the order is not paid here/);
  assert.equal((await webhook(wrong)).status, 422);
  assert.equal((await exceptions("payment_event_rejected")).length, 1, "the same event is raised once");
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["pending", "unfulfilled"]);

  assert.equal((await webhook(completed("evt_right_amount", session(cs, undefined)))).status, 200);
  const done = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([done.paymentStatus, done.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal((await t.db.opsException.findUniqueOrThrow({ where: { id: open.id } })).status, "resolved", "closed by the settlement, not before");
  assert.equal((await exceptions("payment_event_rejected"))[0].status, "open", "a suspicious event is left for a person");
});

test("payment_unmatched survives a settlement that FAILS (database error); the redelivery settles the payment and closes it", async () => {
  const { order, p, cs } = await started();
  await lose(p.id);
  const evt = completed("evt_legacy_paid", session(cs, undefined));
  assert.equal((await webhook(evt)).status, 404);
  const [open] = await exceptions("payment_unmatched");
  assert.equal(await ensureProviderReference(t.db, p.id, "stripe", cs), "attached");

  await t.sql(`CREATE FUNCTION fail_settle() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected settlement failure'; END $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER fail_settle BEFORE UPDATE OF status ON "Payment" FOR EACH ROW WHEN (NEW.status = 'paid') EXECUTE FUNCTION fail_settle()`);
  assert.ok((await webhook(evt)).status >= 500, "the failure is not reported as success");
  assert.equal((await t.db.opsException.findUniqueOrThrow({ where: { id: open.id } })).status, "open");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "pending");
  assert.equal(await t.db.paymentWebhookEvent.count(), 0, "the failed attempt was rolled back, so the provider's retry is processed");

  await t.sql(`DROP TRIGGER fail_settle ON "Payment"`);
  assert.equal((await webhook(evt)).status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "paid");
  assert.equal((await t.db.opsException.findUniqueOrThrow({ where: { id: open.id } })).status, "resolved");
});

test("payment_unmatched closes when the matched paid event becomes a late capture (the refund then has its own exceptions)", async () => {
  const { p } = await closedAttempt();
  const evt = completed("evt_legacy_late", session("cs_test_late", undefined));
  assert.equal((await webhook(evt)).status, 404);
  const [open] = await exceptions("payment_unmatched");
  assert.equal(await ensureProviderReference(t.db, p.id, "stripe", "cs_test_late"), "attached");
  refundMode = "pending";
  assert.equal((await json(await webhook(evt))).outcome, "late_capture");
  assert.equal((await t.db.opsException.findUniqueOrThrow({ where: { id: open.id } })).status, "resolved");
  assert.equal((await exceptions("late_capture"))[0].status, "open", "the money is still not returned, and says so");
});
