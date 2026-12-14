// PayPal (and PayPal next to Stripe) through the real handlers, jobs and admin API on real PostgreSQL. PayPal's REST API is replaced at
// fetch by a small STATEFUL stand-in (orders, approval, captures, refunds, PayPal-Request-Id idempotency, ORDER_ALREADY_CAPTURED, webhook
// verification). No network, no credentials, no money. Proves the shop's side of: server-side order creation, server-side capture only
// while the keys are held, one capture and one licence however often anything is repeated, failure and cancellation, refunds (full and
// partial) with their webhooks, the stale-payment and reconciliation jobs, Stripe and PayPal side by side, and concurrent buyers across
// both providers. What it CANNOT prove is PayPal's real behaviour: that is the sandbox run in docs/PAYMENTS-PAYPAL.md.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { loadConfig } from "../commerce/config";
import { providerForPayment, resolvePaymentProvider } from "../commerce/providers";
import { reconcilePayments } from "../jobs/reconcilePayments";
import { settleStalePayments } from "../jobs/settleStalePayments";
import { setLogSink } from "../logger";
import { MemoryMailTransport } from "../mail/transport";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, staffChoice, staffFulfil, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const WHSEC = "whsec_paypal_integration_test";
const ENV = {
  ...ENABLED_ENV,
  PAYMENT_PROVIDER: undefined,
  PAYMENT_PROVIDERS: "stripe,paypal",
  PAYMENT_SECRET_KEY: "sk_test_paypal_integration",
  PAYMENT_WEBHOOK_SECRET: WHSEC,
  PAYPAL_CLIENT_ID: "integration-client-id-000000000001",
  PAYPAL_CLIENT_SECRET: "integration-client-secret-0000001",
  PAYPAL_WEBHOOK_ID: "WHINTEGRATION0001",
  PAYPAL_ENVIRONMENT: "sandbox",
};
const PP = "https://api-m.sandbox.paypal.com";

// ---------- a stateful PayPal stand-in ----------

interface Money {
  currency_code: string;
  value: string;
}
interface PPOrder {
  id: string;
  status: string;
  reference_id: string;
  custom_id?: string;
  amount: Money;
  captures: { id: string; status: string; amount: Money }[];
  refunds: { id: string; status: string; amount: Money; custom_id?: string }[];
}
const pp = {
  orders: new Map<string, PPOrder>(),
  byRequestId: new Map<string, unknown>(),
  calls: [] as { method: string; path: string; requestId?: string; body?: string }[],
  verify: "SUCCESS" as "SUCCESS" | "FAILURE",
  capture: "ok" as "ok" | "declined" | "down" | "lost", // lost: PayPal captures, the answer never arrives
  refund: "ok" as "ok" | "down" | "lost",
  refundStatus: "COMPLETED" as "COMPLETED" | "PENDING",
  seq: 0,
};
const ppId = (prefix: string) => `${prefix}${String(++pp.seq).padStart(17 - prefix.length, "0")}`;
const view = (o: PPOrder) => ({
  id: o.id,
  status: o.status,
  purchase_units: [{ reference_id: o.reference_id, custom_id: o.custom_id, amount: o.amount, ...(o.captures.length ? { payments: { captures: o.captures.map((c) => ({ ...c, supplementary_data: { related_ids: { order_id: o.id } } })), refunds: o.refunds } } : {}) }],
  links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${o.id}` }],
});
const unprocessable = (issue: string) => Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue }] }, { status: 422 });
const cents = (m: Money) => Math.round(Number(m.value) * 100);

async function paypalApi(url: string, init?: RequestInit): Promise<Response> {
  const path = url.slice(PP.length).split("?")[0];
  const method = init?.method ?? "GET";
  const requestId = (init?.headers as Record<string, string> | undefined)?.["PayPal-Request-Id"];
  pp.calls.push({ method, path, requestId, body: init?.body as string | undefined });
  if (path === "/v1/oauth2/token") return Response.json({ access_token: "integration-token", token_type: "Bearer", expires_in: 32_000 });
  if (path === "/v1/notifications/verify-webhook-signature") return Response.json({ verification_status: pp.verify });
  if (requestId && pp.byRequestId.has(`${path}#${requestId}`)) return Response.json(pp.byRequestId.get(`${path}#${requestId}`)); // PayPal-Request-Id replay
  const remember = (body: unknown) => {
    if (requestId) pp.byRequestId.set(`${path}#${requestId}`, body);
    return Response.json(body, { status: 201 });
  };
  if (method === "POST" && path === "/v2/checkout/orders") {
    const b = JSON.parse(init!.body as string);
    const o: PPOrder = { id: ppId("PPORD"), status: "PAYER_ACTION_REQUIRED", reference_id: b.purchase_units[0].reference_id, custom_id: b.purchase_units[0].custom_id, amount: b.purchase_units[0].amount, captures: [], refunds: [] };
    pp.orders.set(o.id, o);
    return remember(view(o));
  }
  let m = /^\/v2\/checkout\/orders\/([A-Z0-9]+)(\/capture)?$/.exec(path);
  if (m) {
    const o = pp.orders.get(m[1]);
    if (!o) return Response.json({ name: "RESOURCE_NOT_FOUND" }, { status: 404 });
    if (!m[2]) return Response.json(view(o));
    if (pp.capture === "down") return Response.json({ name: "INTERNAL_SERVER_ERROR" }, { status: 503 });
    if (pp.capture === "declined") return unprocessable("INSTRUMENT_DECLINED");
    if (o.captures.length) return unprocessable("ORDER_ALREADY_CAPTURED");
    if (o.status !== "APPROVED") return unprocessable("ORDER_NOT_APPROVED");
    o.captures.push({ id: ppId("CAP"), status: "COMPLETED", amount: o.amount });
    o.status = "COMPLETED";
    if (pp.capture === "lost") {
      remember(view(o));
      return Response.json({ name: "INTERNAL_SERVER_ERROR" }, { status: 503 });
    }
    return remember(view(o));
  }
  m = /^\/v2\/payments\/captures\/([A-Z0-9]+)\/refund$/.exec(path);
  if (m && method === "POST") {
    const o = [...pp.orders.values()].find((x) => x.captures.some((c) => c.id === m![1]));
    if (!o) return Response.json({ name: "RESOURCE_NOT_FOUND" }, { status: 404 });
    if (pp.refund === "down") return Response.json({ name: "INTERNAL_SERVER_ERROR" }, { status: 503 });
    const b = JSON.parse(init!.body as string);
    const done = o.refunds.filter((r) => r.status === "COMPLETED").reduce((s, r) => s + cents(r.amount), 0);
    if (done + cents(b.amount) > cents(o.amount)) return unprocessable("REFUND_AMOUNT_EXCEEDED");
    const r = { id: ppId("REF"), status: pp.refundStatus, amount: b.amount, custom_id: b.custom_id };
    o.refunds.push(r);
    if (pp.refund === "lost") {
      remember(r);
      return Response.json({ name: "INTERNAL_SERVER_ERROR" }, { status: 503 });
    }
    return remember(r);
  }
  return Response.json({ name: "RESOURCE_NOT_FOUND" }, { status: 404 });
}

/** The buyer approves on PayPal's page (only PayPal can do this; the shop never can). */
const approve = (orderId: string) => {
  pp.orders.get(orderId)!.status = "APPROVED";
};
const captureCalls = () => pp.calls.filter((c) => c.method === "POST" && c.path.endsWith("/capture"));

// ---------- harness ----------

let t: TestDatabase;
const realFetch = globalThis.fetch;
let stripeCalls: { url: string; body?: string }[] = [];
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
  Object.assign(pp, { orders: new Map(), byRequestId: new Map(), calls: [], verify: "SUCCESS", capture: "ok", refund: "ok", refundStatus: "COMPLETED" });
  stripeCalls = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith(PP)) return paypalApi(u, init);
    if (u.startsWith("https://api.stripe.com/")) {
      stripeCalls.push({ url: u, body: init?.body as string | undefined });
      if (u.endsWith("/checkout/sessions") && init?.method === "POST") {
        const key = (init.headers as Record<string, string>)["Idempotency-Key"];
        return Response.json({ id: `cs_test_${key.replace(/[^A-Za-z0-9_]/g, "_")}`, url: `https://checkout.stripe.com/c/pay/${key}` });
      }
      return Response.json({ error: { code: "resource_missing" } }, { status: 404 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const at = (minutes = 0) => new Date(NOW.getTime() + minutes * 60_000);
const shop = (minutes = 0) => buildHandlers(testDeps(t.db, { env: ENV, now: at(minutes) }));
const admin = () => buildAdminApi(testDeps(t.db, { env: ENV, session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const PP_HEADERS = () => ({ "paypal-transmission-id": "69cd13f0-d67a-11e5-baa3-778b53f4ae55", "paypal-transmission-time": new Date().toISOString(), "paypal-transmission-sig": "c2lnbmF0dXJl", "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-360caa42", "paypal-auth-algo": "SHA256withRSA" });
function ppWebhook(event: unknown, minutes = 0) {
  const r = new Request(`${SITE}/api/payments/webhook/paypal`, { method: "POST", headers: { "content-type": "application/json", ...PP_HEADERS() }, body: JSON.stringify(event) });
  return shop(minutes).webhook(r, { params: Promise.resolve({ provider: "paypal" }) });
}
function stripeWebhook(event: unknown) {
  const raw = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = `t=${ts},v1=${createHmac("sha256", WHSEC).update(`${ts}.${raw}`).digest("hex")}`;
  return shop().webhook(new Request(`${SITE}/api/payments/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: raw }), { params: Promise.resolve({ provider: "stripe" }) });
}

async function stock(keys: number) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  const csv = ["product,license_key,region", ...Array.from({ length: keys }, (_, i) => `K1-SKU,K1-KEY-${i + 1},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
}

/** One customer: basket, order, payment with `provider`. Returns null when the order is refused (no stock). */
async function buy(email: string, provider: "paypal" | "stripe" = "paypal") {
  const id = await createCustomer(t.db, email);
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const o = await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `order-key-${id.slice(-12)}` } }));
  if (o.status !== 201) return null;
  const order = (await json(o)).order as { id: string; orderNumber: string };
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id, provider }, headers: { "idempotency-key": `pay-key-${id.slice(-12)}` } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  const body = await json(pay);
  return { as, order, pay: body, ppOrder: body.payment.providerReference as string };
}
const capture = (as: string, orderId: string, minutes = 0) => shop(minutes).paymentCapture(req("POST", "/api/payments/capture", { as, body: { orderId } }));
const orderRow = (id: string) => t.db.order.findUniqueOrThrow({ where: { id } });
const assigned = () => t.db.licenceInventory.count({ where: { status: "assigned" } });
const jobCtx = (minutes: number) => ({ db: t.db, now: () => at(minutes), mail: new MemoryMailTransport(), payments: resolvePaymentProvider("stripe", { env: ENV, webhookSecret: WHSEC }), providerFor: (k: string) => providerForPayment(k, loadConfig(ENV), ENV), env: ENV });

// ---------- tests ----------

test("checkout offers both providers; PayPal's order is created on the SERVER with the server's total; nothing is paid by approval alone", async () => {
  const status = await json(await shop().commerceStatus(req("GET", "/api/commerce/status")));
  assert.deepEqual(status.paymentMethods.map((m: { key: string }) => m.key), ["stripe", "paypal"]);
  assert.equal(status.paypal.clientId, ENV.PAYPAL_CLIENT_ID, "the PUBLIC client id only");
  assert.equal(JSON.stringify(status).includes(ENV.PAYPAL_CLIENT_SECRET), false);

  await stock(1);
  const b = (await buy("alice@example.test"))!;
  assert.match(b.pay.redirectUrl, /^https:\/\/www\.sandbox\.paypal\.com\/checkoutnow\?token=/);
  assert.equal(b.pay.payment.provider, "paypal");
  const created = pp.calls.find((c) => c.path === "/v2/checkout/orders")!;
  assert.deepEqual(JSON.parse(created.body!).purchase_units[0].amount, { currency_code: "EUR", value: "125.00" }, "tax included, from the server");
  assert.equal(created.requestId, `create-${b.order.id}:pay-key-${b.as.slice(-12)}`);

  approve(b.ppOrder);
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.status, row.paymentStatus], ["payment_pending", "pending"], "approval at PayPal is not payment");
  assert.equal(await assigned(), 0, "no licence before a confirmed capture");
});

test("capture after approval: paid, invoiced, capture id kept, nothing delivered; repeating (sequential and concurrent) never captures or assigns twice", async () => {
  await stock(2);
  const b = (await buy("bob@example.test"))!;
  approve(b.ppOrder);
  const results = await Promise.all([capture(b.as, b.order.id), capture(b.as, b.order.id), capture(b.as, b.order.id)]);
  for (const r of results) assert.equal(r.status, 200, JSON.stringify(await json(r)));
  assert.equal((await json(await capture(b.as, b.order.id))).outcome, "already_paid");
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1, "PayPal holds exactly one capture");
  assert.equal(await assigned(), 0, "a capture assigns no licence");
  assert.equal(await t.db.invoice.count(), 1);
  const payment = await t.db.payment.findFirstOrThrow();
  assert.equal(payment.providerTransactionId, pp.orders.get(b.ppOrder)!.captures[0].id, "capture id stored for reconciliation");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("the browser cannot fake success: no approval = no capture; another customer's order = 404; an unknown order = 404", async () => {
  await stock(1);
  const b = (await buy("carol@example.test"))!;
  const r = await capture(b.as, b.order.id);
  assert.equal(r.status, 502, "PayPal refused (ORDER_NOT_APPROVED): not paid");
  assert.equal((await orderRow(b.order.id)).paymentStatus, "pending");
  const mallory = `customer:${await createCustomer(t.db, "mallory@example.test")}`;
  approve(b.ppOrder);
  assert.equal((await capture(mallory, b.order.id)).status, 404);
  assert.equal((await capture(b.as, "cm0000000000000000000000")).status, 404);
  assert.equal(await assigned(), 0);
});

test("a declined funding source: 402, nothing changes, the keys stay held; the customer picks another source and the retry captures", async () => {
  await stock(1);
  const b = (await buy("dan@example.test"))!;
  approve(b.ppOrder);
  pp.capture = "declined";
  const r = await capture(b.as, b.order.id);
  assert.equal(r.status, 402);
  assert.equal((await json(r)).error.code, "payment_declined");
  assert.equal((await orderRow(b.order.id)).status, "payment_pending");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1);
  pp.capture = "ok";
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  assert.equal((await orderRow(b.order.id)).fulfilmentStatus, "unfulfilled");
});

test("cancellation: leaving PayPal closes the attempt and returns the key at once; a late approval of the old PayPal order is never captured", async () => {
  await stock(1);
  const b = (await buy("erin@example.test"))!;
  const res = await shop().orderRestoreBasket(req("POST", `/api/orders/${b.order.id}/restore-basket`, { as: b.as, body: {} }), { params: Promise.resolve({ id: b.order.id }) });
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  assert.equal((await json(res)).checkoutClosed, "expired");
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.status, row.paymentStatus], ["failed", "failed"]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1);
  approve(b.ppOrder); // the old PayPal tab is approved after all
  const r = await capture(b.as, b.order.id);
  assert.equal(r.status, 409);
  assert.equal(captureCalls().length, 0, "PayPal was never asked to take the money");
  // The webhook path obeys the same rule.
  const w = await ppWebhook({ id: "WH-LATEAPPROVAL0001", event_type: "CHECKOUT.ORDER.APPROVED", resource: view(pp.orders.get(b.ppOrder)!) });
  assert.equal(w.status, 200);
  assert.equal((await json(w)).outcome, "not_captured");
  assert.equal(captureCalls().length, 0);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("an expired hold: capture is refused (nothing charged) and the stale-payment job closes the uncaptured attempt", async () => {
  await stock(1);
  const b = (await buy("frank@example.test"))!;
  approve(b.ppOrder);
  const late = await capture(b.as, b.order.id, 32); // hold = 30 + 3 minutes; capture needs 2 more
  assert.equal(late.status, 409);
  assert.equal(captureCalls().length, 0);
  const out = await settleStalePayments(jobCtx(60));
  assert.equal(out.closedUncaptured, 1, JSON.stringify(out));
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.status, row.paymentStatus], ["failed", "failed"]);
  assert.equal((await t.db.payment.findFirstOrThrow()).failureCode, "checkout_abandoned");
});

test("webhooks: APPROVED captures server-side (closed tab); replays and the later CAPTURE.COMPLETED change nothing; a bad signature is refused", async () => {
  await stock(1);
  const b = (await buy("gina@example.test"))!;
  approve(b.ppOrder);
  pp.verify = "FAILURE";
  assert.equal((await ppWebhook({ id: "WH-FORGED00000001", event_type: "CHECKOUT.ORDER.APPROVED", resource: view(pp.orders.get(b.ppOrder)!) })).status, 400);
  assert.equal(captureCalls().length, 0, "nothing is acted on before PayPal confirms the signature");
  pp.verify = "SUCCESS";
  const approved = { id: "WH-APPROVED0000001", event_type: "CHECKOUT.ORDER.APPROVED", resource: view(pp.orders.get(b.ppOrder)!) };
  const w = await ppWebhook(approved);
  assert.equal(w.status, 200, JSON.stringify(await json(w)));
  assert.deepEqual([(await orderRow(b.order.id)).paymentStatus, (await orderRow(b.order.id)).fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal((await ppWebhook(approved)).status, 200, "a redelivery is harmless");
  const cap = pp.orders.get(b.ppOrder)!.captures[0];
  const completed = { id: "WH-CAPTURED0000001", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { ...cap, supplementary_data: { related_ids: { order_id: b.ppOrder } } } };
  assert.equal((await ppWebhook(completed)).status, 200);
  assert.equal((await json(await ppWebhook(completed))).outcome, "duplicate");
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1);
  assert.equal(await assigned(), 0, "no webhook, however often delivered, assigns a licence");
  assert.equal(await t.db.invoice.count(), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a capture DENIED by PayPal fails the order and returns the key; a later COMPLETED for it is a late capture (refund requested), never a licence", async () => {
  await stock(1);
  const b = (await buy("hana@example.test"))!;
  const capture = { id: "CAPDENIED00000001", status: "DECLINED", amount: { currency_code: "EUR", value: "125.00" }, supplementary_data: { related_ids: { order_id: b.ppOrder } } };
  assert.equal((await ppWebhook({ id: "WH-DENIED000000001", event_type: "PAYMENT.CAPTURE.DENIED", resource: capture })).status, 200);
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.status, row.paymentStatus], ["failed", "failed"]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1);
  const late = await ppWebhook({ id: "WH-LATECAPTURE0001", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { ...capture, status: "COMPLETED" } });
  assert.equal((await json(late)).outcome, "late_capture");
  assert.equal(await assigned(), 0);
  assert.equal(await t.db.opsException.count({ where: { type: "late_capture" } }), 1);
});

test("refunds through PayPal: partial then the rest, to the capture, idempotent; PayPal's REFUNDED webhooks complete them once", async () => {
  await stock(1);
  const b = (await buy("ivan@example.test"))!;
  approve(b.ppOrder);
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  pp.refundStatus = "PENDING"; // PayPal accepted; the webhook confirms
  const payment = await t.db.payment.findFirstOrThrow();
  const refund = (amountCents: number, key: string) => admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents }, headers: { "idempotency-key": key } }), { params: Promise.resolve({ id: payment.id }) });
  const first = await refund(2_500, "pp-refund-key-0001");
  assert.equal(first.status, 201, JSON.stringify(await json(first)));
  assert.equal((await json(await refund(2_500, "pp-refund-key-0001"))).data.id, (await json(first)).data.id, "same admin key = same refund");
  const posts = pp.calls.filter((c) => c.path.endsWith("/refund"));
  assert.equal(posts.length, 1, "PayPal asked once");
  assert.deepEqual(JSON.parse(posts[0].body!).amount, { currency_code: "EUR", value: "25.00" });
  const r1 = pp.orders.get(b.ppOrder)!.refunds[0];
  const refunded = (r: typeof r1, id: string) => ppWebhook({ id, event_type: "PAYMENT.CAPTURE.REFUNDED", resource: { ...r, status: "COMPLETED" } });
  assert.equal((await refunded(r1, "WH-REFUND000000001")).status, 200);
  assert.equal((await json(await refunded(r1, "WH-REFUND000000001"))).outcome, "duplicate");
  let p = await t.db.payment.findFirstOrThrow();
  assert.equal(p.status, "partially_refunded");
  r1.status = "COMPLETED";

  const rest = await refund(10_000, "pp-refund-key-0002");
  assert.equal(rest.status, 201, JSON.stringify(await json(rest)));
  const r2 = pp.orders.get(b.ppOrder)!.refunds[1];
  assert.equal((await refunded(r2, "WH-REFUND000000002")).status, 200);
  p = await t.db.payment.findFirstOrThrow();
  assert.equal(p.status, "refunded");
  assert.equal((await t.db.refund.findMany({ where: { status: "succeeded" } })).length, 2);
  // Over-refunding is refused by the ledger before PayPal is asked.
  assert.notEqual((await refund(1, "pp-refund-key-0003")).status, 201);
  assert.equal(pp.calls.filter((c) => c.path.endsWith("/refund")).length, 2);
});

test("a refund made in PayPal's dashboard is a provider case with a hold, not a ledger entry", async () => {
  await stock(1);
  const b = (await buy("jack@example.test"))!;
  approve(b.ppOrder);
  await capture(b.as, b.order.id);
  const cap = pp.orders.get(b.ppOrder)!.captures[0];
  const external = { id: "EXTREF00000000001", status: "COMPLETED", amount: { currency_code: "EUR", value: "10.00" }, links: [{ rel: "up", href: `${PP}/v2/payments/captures/${cap.id}` }] };
  pp.orders.get(b.ppOrder)!.refunds.push(external);
  const prev = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u === `${PP}/v2/payments/refunds/${external.id}`) return Response.json(external);
    if (u === `${PP}/v2/payments/captures/${cap.id}`) return Response.json({ ...cap, supplementary_data: { related_ids: { order_id: b.ppOrder } } });
    return prev(url, init);
  }) as typeof fetch;
  const w = await ppWebhook({ id: "WH-EXTERNALREF0001", event_type: "PAYMENT.CAPTURE.REFUNDED", resource: external });
  assert.equal(w.status, 200, JSON.stringify(await json(w)));
  assert.deepEqual([(await json(w)).outcome, (await json(w)).matched], ["recorded", true]);
  assert.equal(await t.db.refund.count(), 0, "not booked in the ledger");
  assert.equal(await t.db.providerCase.count({ where: { holdsPayment: true } }), 1);
});

test("reconciliation: agreement raises nothing and keeps the capture id; a refund made only at PayPal is reported; a lost capture is a late capture", async () => {
  await stock(2);
  const b = (await buy("kim@example.test"))!;
  approve(b.ppOrder);
  await capture(b.as, b.order.id);
  let out = await reconcilePayments(jobCtx(5));
  assert.deepEqual([out.checked, out.matched, out.mismatched, out.refundMismatched], [1, 1, 0, 0], JSON.stringify(out));

  pp.orders.get(b.ppOrder)!.refunds.push({ id: "DASHREF0000000001", status: "COMPLETED", amount: { currency_code: "EUR", value: "5.00" } });
  out = await reconcilePayments(jobCtx(10));
  assert.equal(out.refundMismatched, 1);
  assert.equal(await t.db.opsException.count({ where: { type: "payment_refund_mismatch", status: "open" } }), 1);
  assert.equal((await reconcilePayments(jobCtx(15))).refundMismatched, 1, "raised again but recorded once");
  assert.equal(await t.db.opsException.count({ where: { type: "payment_refund_mismatch" } }), 1);

  // A second buyer's attempt was closed locally, but PayPal shows it captured (e.g. a capture whose answer was lost).
  const c = (await buy("lee@example.test"))!;
  await shop().orderRestoreBasket(req("POST", `/api/orders/${c.order.id}/restore-basket`, { as: c.as, body: {} }), { params: Promise.resolve({ id: c.order.id }) });
  const o = pp.orders.get(c.ppOrder)!;
  o.captures.push({ id: "CAPLOST0000000001", status: "COMPLETED", amount: o.amount });
  o.status = "COMPLETED";
  out = await reconcilePayments(jobCtx(20));
  assert.equal(out.lateCaptures, 1, JSON.stringify(out));
  assert.equal(await t.db.opsException.count({ where: { type: "late_capture" } }), 1);
  assert.equal(await assigned(), 0, "no job and no capture event assigns a licence");
});

test("Stripe is preserved next to PayPal: card checkout still goes to Stripe and its webhook still pays; refunds go to each payment's own provider", async () => {
  await stock(2);
  const s = (await buy("mia@example.test", "stripe"))!;
  assert.match(s.pay.redirectUrl, /^https:\/\/checkout\.stripe\.com\//);
  const cs = (await t.db.payment.findFirstOrThrow({ where: { provider: "stripe" } })).providerPaymentId!;
  const paid = await stripeWebhook({ id: "evt_card_1", type: "checkout.session.completed", data: { object: { id: cs, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid", payment_intent: "pi_test_card_1" } } });
  assert.equal(paid.status, 200, JSON.stringify(await json(paid)));
  assert.equal((await orderRow(s.order.id)).fulfilmentStatus, "unfulfilled");
  assert.equal((await t.db.payment.findFirstOrThrow({ where: { provider: "stripe" } })).providerTransactionId, "pi_test_card_1");

  const p = (await buy("noah@example.test", "paypal"))!;
  approve(p.ppOrder);
  assert.equal((await capture(p.as, p.order.id)).status, 200);
  assert.equal(await assigned(), 0, "neither provider's payment delivers anything");

  // A PayPal refund never touches Stripe; the Stripe payment's refund goes to Stripe (its stub refuses here, which only proves the routing).
  const ppPayment = await t.db.payment.findFirstOrThrow({ where: { provider: "paypal" } });
  const before = stripeCalls.length;
  const r = await admin().refundPost(req("POST", `/api/admin/payments/${ppPayment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents: 1_000 }, headers: { "idempotency-key": "route-refund-0001" } }), { params: Promise.resolve({ id: ppPayment.id }) });
  assert.equal(r.status, 201, JSON.stringify(await json(r)));
  assert.equal(stripeCalls.length, before, "no Stripe call for a PayPal refund");
  const stripePayment = await t.db.payment.findFirstOrThrow({ where: { provider: "stripe" } });
  const ppBefore = pp.calls.length;
  await admin().refundPost(req("POST", `/api/admin/payments/${stripePayment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents: 1_000 }, headers: { "idempotency-key": "route-refund-0002" } }), { params: Promise.resolve({ id: stripePayment.id }) });
  assert.ok(stripeCalls.length > before, "Stripe was asked");
  assert.equal(pp.calls.length, ppBefore, "PayPal was not");

  // A provider that is not offered cannot be chosen.
  const z = await createCustomer(t.db, "zoe@example.test");
  const refused = await shop().paymentsPost(req("POST", "/api/payments", { as: `customer:${z}`, body: { orderId: s.order.id, provider: "fake" }, headers: { "idempotency-key": "pay-key-refused01" } }));
  assert.equal(refused.status, 422);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("concurrent buyers across both providers for the last 3 keys: 3 sales, no key twice, every refusal clean", async () => {
  await stock(3);
  const emails = Array.from({ length: 8 }, (_, i) => `buyer${i}@example.test`);
  const started = await Promise.all(emails.map((e, i) => buy(e, i % 2 ? "stripe" : "paypal")));
  const winners = started.filter((b): b is NonNullable<typeof b> => b !== null);
  assert.equal(winners.length, 3, "exactly as many orders as keys");
  await Promise.all(
    winners.map(async (b, i) => {
      if (b.pay.payment.provider === "paypal") {
        approve(b.ppOrder);
        await Promise.all([capture(b.as, b.order.id), capture(b.as, b.order.id)]);
      } else {
        const cs = (await t.db.payment.findFirstOrThrow({ where: { orderId: b.order.id } })).providerPaymentId!;
        const evt = { id: `evt_conc_${i}`, type: "checkout.session.completed", data: { object: { id: cs, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid" } } };
        await Promise.all([stripeWebhook(evt), stripeWebhook(evt)]);
      }
    }),
  );
  assert.equal(await t.db.order.count({ where: { paymentStatus: "paid" } }), 3);
  assert.equal(await assigned(), 0, "paid is not delivered");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 3, "each paid order still holds its own key");
  // staff approve every order: three different keys, no key twice
  for (const o of await t.db.order.findMany({ select: { id: true } })) assert.equal((await staffFulfil(t.db, o.id)).ok, true);
  assert.equal(await t.db.order.count({ where: { fulfilmentStatus: "fulfilled" } }), 3);
  assert.equal(await assigned(), 3);
  const keys = await t.db.licenceAssignment.findMany({ where: { revokedAt: null }, select: { inventoryId: true } });
  assert.equal(new Set(keys.map((k) => k.inventoryId)).size, 3);
  assert.equal(await t.db.payment.count({ where: { status: "paid" } }), 3);
  assert.equal(await t.db.invoice.count(), 3);
  assert.deepEqual(await inventoryViolations(t), []);
});

// ---------- payment never delivers a licence, for either provider, by any path ----------

test("PayPal: a successful capture marks the order paid and holds its key, but delivers nothing until staff select the key and approve", async () => {
  await stock(2);
  const b = (await buy("manual-pp@example.test"))!;
  approve(b.ppOrder);
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.status, row.paymentStatus, row.fulfilmentStatus], ["paid", "paid", "unfulfilled"]);
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1, "the money WAS taken, exactly once");
  assert.equal(await assigned(), 0, "but no licence was assigned");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1, "the key stays held for this order");
  assert.deepEqual((await t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } } })).map((m) => m.template), ["payment_received"]);
  // repeating the capture still delivers nothing
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  assert.equal(await assigned(), 0);

  // approval without a key selection completes nothing
  const bare = await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId: b.order.id } }));
  assert.equal(bare.status, 422);
  assert.equal(await assigned(), 0);
  const done = await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId: b.order.id, keys: await staffChoice(t.db, b.order.id) } }));
  assert.equal(done.status, 200, JSON.stringify(await json(done)));
  assert.deepEqual([(await orderRow(b.order.id)).fulfilmentStatus, await assigned()], ["fulfilled", 1]);
  assert.deepEqual((await t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } }, orderBy: { createdAt: "asc" } })).map((m) => m.template), ["payment_received", "licence_ready"]);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("Stripe: a paid checkout webhook (and its redelivery) marks the order paid, holds the key and delivers nothing until staff approve", async () => {
  await stock(2);
  const s = (await buy("manual-card@example.test", "stripe"))!;
  const cs = (await t.db.payment.findFirstOrThrow({ where: { provider: "stripe" } })).providerPaymentId!;
  const evt = { id: "evt_manual_1", type: "checkout.session.completed", data: { object: { id: cs, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid", payment_intent: "pi_manual_1" } } };
  assert.equal((await stripeWebhook(evt)).status, 200);
  assert.equal((await stripeWebhook(evt)).status, 200, "a redelivery is harmless");
  const row = await orderRow(s.order.id);
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal(await assigned(), 0);
  assert.equal((await t.db.payment.findFirstOrThrow({ where: { provider: "stripe" } })).providerTransactionId, "pi_manual_1", "the transaction id is still kept for reconciliation");
  assert.deepEqual((await t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } } })).map((m) => m.template), ["payment_received"]);
  assert.equal((await staffFulfil(t.db, s.order.id)).ok, true);
  assert.deepEqual([(await orderRow(s.order.id)).fulfilmentStatus, await assigned()], ["fulfilled", 1]);
});

test("SCHEDULED JOBS: the stale-payment job and the reconciliation job settle a payment PayPal reports as captured, and neither allocates nor delivers a key", async () => {
  await stock(2);
  // A buyer whose capture succeeded at PayPal but whose answer (and webhooks) never reached us: still pending here.
  const b = (await buy("job-pp@example.test"))!;
  approve(b.ppOrder);
  const o = pp.orders.get(b.ppOrder)!;
  o.captures.push({ id: "CAPJOB00000000001", status: "COMPLETED", amount: o.amount });
  o.status = "COMPLETED";
  const stale = await settleStalePayments(jobCtx(60));
  assert.equal(stale.settledPaid, 1, JSON.stringify(stale));
  const row = await orderRow(b.order.id);
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"], "paid and waiting for the team");
  assert.equal(await assigned(), 0, "the stale-payment job assigned nothing");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1, "the key is held, not selected");
  assert.deepEqual((await t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } } })).map((m) => m.template), ["payment_received"]);

  // Reconciliation, repeatedly, still never delivers.
  await reconcilePayments(jobCtx(65));
  await reconcilePayments(jobCtx(70));
  assert.equal(await assigned(), 0, "the reconciliation job assigned nothing");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "licence_ready" } }), 0);

  // A Stripe payment found paid by the same jobs behaves the same way.
  const s = (await buy("job-card@example.test", "stripe"))!;
  const cs = (await t.db.payment.findFirstOrThrow({ where: { orderId: s.order.id } })).providerPaymentId!;
  const evt = { id: "evt_job_1", type: "checkout.session.completed", data: { object: { id: cs, object: "checkout.session", amount_total: 12_500, currency: "eur", status: "complete", payment_status: "paid", payment_intent: "pi_job_1" } } };
  assert.equal((await stripeWebhook(evt)).status, 200);
  await reconcilePayments(jobCtx(80));
  await settleStalePayments(jobCtx(90));
  assert.equal(await assigned(), 0);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "licence_ready" } }), 0);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("refunding a paid order that was never approved returns its held key to stock and delivers nothing", async () => {
  await stock(1);
  const b = (await buy("manual-refund@example.test"))!;
  approve(b.ppOrder);
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId: b.order.id } });
  const r = await admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Customer changed their mind before review", amountCents: payment.amountCents }, headers: { "idempotency-key": "refund-manual-0001" } }), { params: Promise.resolve({ id: payment.id }) });
  assert.ok([200, 201].includes(r.status), JSON.stringify(await json(r)));
  assert.equal(await assigned(), 0, "no key was ever delivered");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1, "the held key is back in stock");
  assert.deepEqual(await inventoryViolations(t), []);
});

// ---------- failure recovery and duplicates (added 2026-12-13) ----------

test("PayPal down during capture: 5xx to the browser, nothing paid, key still held; after recovery one retry captures once", async () => {
  await stock(1);
  const b = (await buy("outage1@example.test"))!;
  approve(b.ppOrder);
  pp.capture = "down";
  const r = await capture(b.as, b.order.id);
  assert.ok(r.status >= 500 && r.status < 600, `status ${r.status}: ${JSON.stringify(await json(r))}`);
  const row = await orderRow(b.order.id);
  assert.notEqual(row.paymentStatus, "paid");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1);
  assert.equal(await assigned(), 0);
  pp.capture = "ok";
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1);
  assert.equal((await orderRow(b.order.id)).paymentStatus, "paid");
  assert.equal(await t.db.invoice.count(), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("ambiguous capture: PayPal captured but the answer was lost; the shop re-reads PayPal, pays once, never captures twice, delivers nothing", async () => {
  await stock(1);
  const b = (await buy("lost1@example.test"))!;
  approve(b.ppOrder);
  pp.capture = "lost";
  const first = await capture(b.as, b.order.id);
  assert.equal(first.status, 200, JSON.stringify(await json(first)));
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1, "PayPal captured once");
  pp.capture = "ok";
  assert.equal((await json(await capture(b.as, b.order.id))).outcome, "already_paid");
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1, "never a second charge");
  assert.equal(captureCalls().length, 1, "and the shop did not even ask PayPal to capture again");
  const p = await t.db.payment.findFirstOrThrow();
  assert.equal(p.providerTransactionId, pp.orders.get(b.ppOrder)!.captures[0].id);
  assert.deepEqual([(await orderRow(b.order.id)).paymentStatus, (await orderRow(b.order.id)).fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal(await assigned(), 0);
  assert.equal(await t.db.invoice.count(), 1);
});

test("ambiguous capture settled by the webhook instead of a retry: the CAPTURE.COMPLETED event pays the order once", async () => {
  await stock(1);
  const b = (await buy("lost2@example.test"))!;
  approve(b.ppOrder);
  pp.capture = "lost";
  await capture(b.as, b.order.id);
  pp.capture = "ok";
  const cap = pp.orders.get(b.ppOrder)!.captures[0];
  const ev = { id: "WH-AFTERLOST000001", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { ...cap, supplementary_data: { related_ids: { order_id: b.ppOrder } } } };
  assert.equal((await ppWebhook(ev)).status, 200);
  assert.equal((await orderRow(b.order.id)).paymentStatus, "paid");
  assert.equal((await capture(b.as, b.order.id)).status, 200, "a later browser retry is harmless");
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1);
  assert.equal(await t.db.invoice.count(), 1);
  assert.equal(await assigned(), 0);
});

test("the same webhook delivered concurrently many times is processed once", async () => {
  await stock(1);
  const b = (await buy("dup1@example.test"))!;
  approve(b.ppOrder);
  const ev = { id: "WH-CONCURRENT00001", event_type: "CHECKOUT.ORDER.APPROVED", resource: view(pp.orders.get(b.ppOrder)!) };
  const rs = await Promise.all(Array.from({ length: 6 }, () => ppWebhook(ev)));
  for (const r of rs) assert.equal(r.status, 200, JSON.stringify(await json(r)));
  assert.equal(pp.orders.get(b.ppOrder)!.captures.length, 1);
  assert.equal(await t.db.invoice.count(), 1);
  assert.equal(await t.db.paymentWebhookEvent.count({ where: { provider: "paypal", eventId: "WH-CONCURRENT00001" } }), 1);
  assert.equal(await assigned(), 0);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("PayPal unreachable for signature verification: the webhook is answered 5xx (so PayPal redelivers), nothing is acted on", async () => {
  await stock(1);
  const b = (await buy("verifydown@example.test"))!;
  approve(b.ppOrder);
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith("/v1/notifications/verify-webhook-signature")) throw new TypeError("fetch failed");
    return real(url, init);
  }) as typeof fetch;
  const r = await ppWebhook({ id: "WH-VERIFYDOWN00001", event_type: "CHECKOUT.ORDER.APPROVED", resource: view(pp.orders.get(b.ppOrder)!) });
  globalThis.fetch = real;
  assert.ok(r.status >= 500, `status ${r.status}`);
  assert.equal(captureCalls().length, 0);
  assert.equal(await t.db.paymentWebhookEvent.count(), 0, "an unverified event is not recorded as handled");
});

test("a refund while PayPal is down is recorded as FAILED (never as made); the retry with the same key refunds once", async () => {
  await stock(1);
  const b = (await buy("refunddown@example.test"))!;
  approve(b.ppOrder);
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  const payment = await t.db.payment.findFirstOrThrow();
  const refund = () => admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents: 2_500 }, headers: { "idempotency-key": "pp-refund-outage-01" } }), { params: Promise.resolve({ id: payment.id }) });
  pp.refund = "down";
  const failed = await json(await refund());
  assert.equal(failed.data.status, "failed");
  assert.equal(failed.data.failureCode, "provider_error");
  assert.equal(pp.orders.get(b.ppOrder)!.refunds.length, 0);
  assert.equal((await t.db.payment.findFirstOrThrow()).status, "paid", "the customer is not shown as refunded");
  pp.refund = "ok";
  const again = await refund();
  const body = await json(again);
  assert.equal(body.data.id, failed.data.id, "the same ledger entry is retried, not a new one");
  assert.equal(body.data.status, "succeeded");
  assert.equal(body.data.attempts, 2);
  assert.equal(pp.orders.get(b.ppOrder)!.refunds.length, 1, "PayPal refunded once");
  assert.equal(await t.db.refund.count(), 1);
  assert.equal((await t.db.payment.findFirstOrThrow()).status, "partially_refunded");
});

test("ambiguous refund: PayPal refunded but the answer was lost; the retry with the same key adopts PayPal's refund and never refunds twice", async () => {
  await stock(1);
  const b = (await buy("refundlost@example.test"))!;
  approve(b.ppOrder);
  assert.equal((await capture(b.as, b.order.id)).status, 200);
  const payment = await t.db.payment.findFirstOrThrow();
  const refund = () => admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents: 2_500 }, headers: { "idempotency-key": "pp-refund-lost-001" } }), { params: Promise.resolve({ id: payment.id }) });
  pp.refund = "lost";
  assert.equal((await json(await refund())).data.status, "failed");
  assert.equal(pp.orders.get(b.ppOrder)!.refunds.length, 1, "PayPal did refund");
  pp.refund = "ok";
  const second = await json(await refund());
  assert.equal(second.data.status, "succeeded");
  assert.equal(second.data.providerRefundId, pp.orders.get(b.ppOrder)!.refunds[0].id, "the ledger holds PayPal's own refund id");
  assert.equal(pp.orders.get(b.ppOrder)!.refunds.length, 1, "no second refund at PayPal");
  assert.equal(await t.db.refund.count(), 1);
  assert.equal((await t.db.refund.aggregate({ _sum: { amountCents: true } }))._sum.amountCents, 2_500);
});
