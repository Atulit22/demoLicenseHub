// The Stripe provider through the real handlers on real PostgreSQL. The Stripe API is stubbed at fetch (no network, no keys); webhooks are
// signed exactly as Stripe signs them. Proves: checkout redirects to the hosted page, a signed "completed" event pays, fulfils and invoices
// the order, a duplicate delivery changes nothing, a bad signature is refused, unrelated events are acknowledged and ignored, and an
// expired session fails the order and returns the key. A real Stripe test-mode run is still required before go-live.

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
let stripeCalls: { url: string; body: string | undefined; headers: Record<string, string> }[] = [];
/** What the stubbed POST /v1/checkout/sessions/{id}/expire answers (per test). */
let expireAnswer: () => Response = () => Response.json({ status: "expired" });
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
  stripeCalls = [];
  expireAnswer = () => Response.json({ status: "expired" });
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith("https://api.stripe.com/")) return realFetch(url, init);
    stripeCalls.push({ url: u, body: init?.body as string | undefined, headers: init?.headers as Record<string, string> });
    if (u.endsWith("/checkout/sessions") && init?.method === "POST") {
      const key = (init.headers as Record<string, string>)["Idempotency-Key"];
      return Response.json({ id: `cs_test_${key}`, url: `https://checkout.stripe.com/c/pay/cs_test_${key}` });
    }
    if (u.endsWith("/expire") && init?.method === "POST") return expireAnswer();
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
  const r = new Request(`${SITE}/api/payments/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: raw });
  return shop().webhook(r, { params: Promise.resolve({ provider: "stripe" }) });
}

async function checkout() {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  const csv = ["product,license_key,region", "K1-SKU,K1-KEY-1,"].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  const id = await createCustomer(t.db, "alice@example.test");
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const order = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  return { order, pay: await json(pay) };
}
const session = (id: string, over: Record<string, unknown> = {}) => ({ id, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid", ...over });

test("checkout goes to Stripe's hosted page; a signed completed event pays, fulfils and invoices the order exactly once", async () => {
  const { order, pay } = await checkout();
  assert.match(pay.redirectUrl, /^https:\/\/checkout\.stripe\.com\//);
  const create = stripeCalls.find((c) => c.url.endsWith("/checkout/sessions"))!;
  assert.equal(create.headers["Idempotency-Key"], `${order.id}:pay-key-0001`, "the stored, order-scoped payment key");
  assert.equal(new URLSearchParams(create.body).get("line_items[0][price_data][unit_amount]"), "12500", "the server's total, tax included");
  const cs = (await t.db.payment.findFirstOrThrow()).providerPaymentId!;
  assert.match(cs, /^cs_test_/);

  const evt = { id: "evt_1", type: "checkout.session.completed", data: { object: session(cs) } };
  const res = await webhook(evt);
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "fulfilled"]);
  assert.equal(await t.db.invoice.count(), 1);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "assigned" } }), 1);

  assert.equal((await json(await webhook(evt))).outcome, "duplicate", "Stripe redelivers: nothing happens twice");
  assert.equal(await t.db.invoice.count(), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a wrong signature is refused before anything is read; unrelated events are acknowledged and ignored", async () => {
  const { order } = await checkout();
  const cs = (await t.db.payment.findFirstOrThrow()).providerPaymentId!;
  assert.equal((await webhook({ id: "evt_x", type: "checkout.session.completed", data: { object: session(cs) } }, "whsec_attacker")).status, 400);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "pending");
  const ignored = await webhook({ id: "evt_y", type: "customer.created", data: { object: {} } });
  assert.equal(ignored.status, 200);
  assert.equal((await json(ignored)).outcome, "ignored");
});

test("an expired session fails the order and returns the held key to stock", async () => {
  const { order } = await checkout();
  const cs = (await t.db.payment.findFirstOrThrow()).providerPaymentId!;
  assert.equal((await webhook({ id: "evt_exp", type: "checkout.session.expired", data: { object: session(cs, { status: "expired", payment_status: "unpaid" }) } })).status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.status, row.paymentStatus], ["failed", "failed"]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1);
  assert.equal(await t.db.invoice.count(), 0);
});

test("an amount that does not match the payment is rejected and changes nothing", async () => {
  const { order } = await checkout();
  const cs = (await t.db.payment.findFirstOrThrow()).providerPaymentId!;
  const res = await webhook({ id: "evt_bad", type: "checkout.session.completed", data: { object: session(cs, { amount_total: 1 }) } });
  assert.equal(res.status, 422);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "pending");
});

// Leaving the Stripe page (cancel_url -> restore-basket) must not leave that page payable: the customer gets their basket back and may
// order again, so a still-open session for the first order could otherwise be paid too (two charges, two sets of keys).
test("leaving the payment page closes the Stripe session; its expiry event then fails the order and returns the key", async () => {
  const { order } = await checkout();
  const cs = (await t.db.payment.findFirstOrThrow()).providerPaymentId!;
  const as = `customer:${(await t.db.customer.findFirstOrThrow()).id}`;
  const res = await shop().orderRestoreBasket(req("POST", `/api/orders/${order.id}/restore-basket`, { as, body: {} }), { params: Promise.resolve({ id: order.id }) });
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  assert.equal((await json(res)).checkoutClosed, "expired");
  const expire = stripeCalls.filter((c) => c.url.endsWith(`/checkout/sessions/${encodeURIComponent(cs)}/expire`));
  assert.equal(expire.length, 1, "Stripe was asked to expire exactly this session");
  // The order is not cancelled locally (a payment is in flight); Stripe's own expiry event settles it through the webhook path.
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "payment_pending");
  assert.equal((await webhook({ id: "evt_exp_restore", type: "checkout.session.expired", data: { object: session(cs, { status: "expired", payment_status: "unpaid" }) } })).status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([row.status, row.paymentStatus], ["failed", "failed"]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1, "the key is back in stock at once, not after the hold");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("restore-basket still answers when the session is already closed or Stripe cannot be reached", async () => {
  const { order } = await checkout();
  const as = `customer:${(await t.db.customer.findFirstOrThrow()).id}`;
  const restore = () => shop().orderRestoreBasket(req("POST", `/api/orders/${order.id}/restore-basket`, { as, body: {} }), { params: Promise.resolve({ id: order.id }) });
  expireAnswer = () => Response.json({ error: { code: "checkout_session_not_open" } }, { status: 400 });
  assert.equal((await json(await restore())).checkoutClosed, "not_open");
  expireAnswer = () => Response.json({}, { status: 503 });
  const res = await restore();
  assert.equal(res.status, 200, "a provider outage never blocks the customer getting their basket back");
  assert.equal((await json(res)).checkoutClosed, "failed");
  assert.equal((await t.db.payment.findFirstOrThrow()).status, "pending", "nothing local changed: the session still runs out on its own");
});
