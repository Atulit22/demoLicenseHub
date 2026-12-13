// LOCAL PROVIDER-CONTRACT TESTS for the Stripe integration. This is NOT Stripe test-mode verification: no Stripe account, key or network is involved.
// The Stripe API is stubbed at fetch and webhooks are signed exactly as Stripe signs them, on real PostgreSQL through the real handlers. These cases are
// the hostile and failure ones the other Stripe suites do not name: a missing, replayed or wrong-scheme signature, malformed payloads, a concurrent
// duplicate delivery, out-of-order events, and Stripe failing or timing out when the checkout session is created. In every case no key is assigned,
// no money state is invented and the failure stays recoverable.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const WHSEC = "whsec_integration_test";
const ENV = { ...ENABLED_ENV, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "sk_test_integration", PAYMENT_WEBHOOK_SECRET: WHSEC };

let t: TestDatabase;
const realFetch = globalThis.fetch;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});
async function resetDb() {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
}
beforeEach(async () => {
  await resetDb();
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith("https://api.stripe.com/")) return realFetch(url, init);
    if (u.endsWith("/checkout/sessions") && init?.method === "POST") {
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
const signed = (raw: string, ts = Math.floor(Date.now() / 1000), secret = WHSEC) => ({ "stripe-signature": `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex")}` });
function rawWebhook(raw: string, headers: Record<string, string>) {
  return shop().webhook(new Request(`${SITE}/api/payments/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: raw }), { params: Promise.resolve({ provider: "stripe" }) });
}
const webhook = (event: unknown) => {
  const raw = JSON.stringify(event);
  return rawWebhook(raw, signed(raw));
};
const session = (id: string, over: Record<string, unknown> = {}) => ({ id, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid", ...over });

async function orderToPay() {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: ["product,license_key,region", "K1-SKU,K1-KEY-1,"].join("\n") } }))).status, 201);
  const id = await createCustomer(t.db, "alice@example.test");
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const order = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  const pay = () => shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id }, headers: { "idempotency-key": "pay-key-0001" } }));
  return { order, pay };
}
async function checkout() {
  const { order, pay } = await orderToPay();
  assert.equal((await pay()).status, 201);
  return { order, cs: (await t.db.payment.findFirstOrThrow()).providerPaymentId! };
}
async function state(orderId: string) {
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  return { status: o.status, payment: o.paymentStatus, fulfilment: o.fulfilmentStatus, invoices: await t.db.invoice.count(), assigned: await t.db.licenceAssignment.count() };
}
/** Replaces the POST /v1/checkout/sessions answer; returns the Idempotency-Key of every create attempt. */
function stripeCreate(answer: (n: number) => Response | Error) {
  const base = globalThis.fetch;
  let n = 0;
  const keys: string[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url) === "https://api.stripe.com/v1/checkout/sessions" && init?.method === "POST") {
      keys.push((init.headers as Record<string, string>)["Idempotency-Key"]);
      const a = answer(++n);
      if (a instanceof Error) throw a;
      return a;
    }
    return base(url, init);
  }) as typeof fetch;
  return keys;
}

test("CONTRACT: no signature header, a replayed (old) signature or a non-v1 scheme are refused and change nothing", async () => {
  const { order, cs } = await checkout();
  const raw = JSON.stringify({ id: "evt_sig", type: "checkout.session.completed", data: { object: session(cs) } });
  const before = await state(order.id);
  assert.equal((await rawWebhook(raw, {})).status, 400, "missing signature");
  assert.equal((await rawWebhook(raw, signed(raw, Math.floor(Date.now() / 1000) - 3600))).status, 400, "a validly signed but hour-old event is a replay");
  assert.equal((await rawWebhook(raw, { "stripe-signature": "t=1,v0=deadbeef" })).status, 400, "a scheme that is not v1");
  assert.equal((await rawWebhook(raw, { "stripe-signature": "" })).status, 400, "empty signature");
  assert.deepEqual(await state(order.id), before);
  assert.equal(await t.db.paymentWebhookEvent.count(), 0, "a refused delivery leaves no event row");
  assert.equal((await rawWebhook(raw, signed(raw))).status, 200, "the same body with a fresh valid signature is accepted: only the signature was the problem");
});

test("CONTRACT: a malformed payload with a VALID signature is refused without a state change", async () => {
  const { order } = await checkout();
  const before = await state(order.id);
  for (const raw of ["{not json", "[]", "null", JSON.stringify({ type: "checkout.session.completed", data: { object: {} } }), JSON.stringify({ id: "evt_m", data: {} })]) {
    const res = await rawWebhook(raw, signed(raw));
    assert.ok(res.status >= 400 && res.status < 500, `${raw.slice(0, 40)} answered ${res.status}`);
  }
  assert.deepEqual(await state(order.id), before);
  assert.equal(await t.db.licenceAssignment.count(), 0);
});

test("CONTRACT: six simultaneous deliveries of the same paid event settle the order once", async () => {
  const { order, cs } = await checkout();
  const evt = { id: "evt_conc", type: "checkout.session.completed", data: { object: session(cs) } };
  const results = await Promise.all(Array.from({ length: 6 }, () => webhook(evt)));
  assert.ok(results.every((r) => r.status === 200 || r.status === 409), results.map((r) => r.status).join());
  assert.deepEqual(await state(order.id), { status: "paid", payment: "paid", fulfilment: "unfulfilled", invoices: 1, assigned: 0 });
  assert.equal(await t.db.paymentWebhookEvent.count({ where: { eventId: "evt_conc" } }), 1, "one stored event, unique on (provider, eventId)");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("CONTRACT: out of order, the expiry event arriving AFTER the paid event does not undo the payment", async () => {
  const { order, cs } = await checkout();
  assert.equal((await webhook({ id: "evt_o1", type: "checkout.session.completed", data: { object: session(cs) } })).status, 200);
  const paid = await state(order.id);
  const late = await webhook({ id: "evt_o2", type: "checkout.session.expired", data: { object: session(cs, { status: "expired", payment_status: "unpaid" }) } });
  assert.ok(late.status < 500, `answered ${late.status}`);
  assert.deepEqual(await state(order.id), paid, "still paid, still one invoice, nothing assigned");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 0, "the held key is not returned to stock for a paid order");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("CONTRACT: Stripe rejecting the session request (400 invalid request, 402 declined, 429, 500) never gives a redirect, a paid order or a key", async () => {
  for (const [code, body] of [[400, { error: { type: "invalid_request_error", code: "parameter_invalid_integer" } }], [402, { error: { type: "card_error", code: "card_declined" } }], [429, { error: { type: "rate_limit" } }], [500, {}]] as const) {
    await resetDb();
    const { order, pay } = await orderToPay();
    stripeCreate(() => Response.json(body, { status: code }));
    const res = await pay();
    const b = await json(res);
    assert.ok(res.status >= 400, `${code}: answered ${res.status}`);
    assert.equal(b.redirectUrl, undefined, `${code}: no redirect`);
    const s = await state(order.id);
    assert.notEqual(s.payment, "paid", `${code}`);
    assert.equal(s.assigned, 0, `${code}`);
    assert.equal(s.invoices, 0, `${code}`);
    assert.deepEqual(await inventoryViolations(t), [], `${code}`);
  }
});

test("CONTRACT: a timeout creating the session is an unknown outcome recorded as failed, never paid; a replay or a second attempt does not call Stripe again and the key returns to stock", async () => {
  const { order, pay } = await orderToPay();
  const keys = stripeCreate((n) => (n === 1 ? new Error("The operation was aborted due to timeout") : Response.json({ id: "cs_test_retry", url: "https://checkout.stripe.com/c/pay/cs_test_retry" })));
  const first = await pay();
  assert.ok(!(await json(first)).redirectUrl, "no redirect after a timeout");
  assert.equal((await t.db.payment.findFirstOrThrow()).status, "failed");
  assert.notEqual((await state(order.id)).payment, "paid", "an unknown outcome is never treated as paid");
  const replay = await pay();
  assert.equal(keys.length, 1, "the same customer key is the same attempt: Stripe is not asked again");
  assert.ok(!(await json(replay)).redirectUrl);
  const again = await shop().paymentsPost(req("POST", "/api/payments", { as: `customer:${(await t.db.customer.findFirstOrThrow()).id}`, body: { orderId: order.id }, headers: { "idempotency-key": "pay-key-0002" } }));
  assert.equal(again.status, 409, "the failed order cannot be paid again: the customer starts a new checkout from their basket");
  assert.equal(keys.length, 1, "and Stripe is not asked at all");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1, "the held key went back to stock");
  assert.equal((await state(order.id)).assigned, 0);
});
