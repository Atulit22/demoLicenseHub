// The real route handlers, driven end to end against a real PostgreSQL: request gates -> validation -> commerce
// switch -> handler -> repository -> database. The commerce switch is ON only inside these isolated tests, with
// test-only products, a test payment provider and a made-up tax country. Authentication does not exist in the
// product, so tests identify a caller with an `x-test-session` header through an injected authenticator.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { join } from "node:path";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { registerPaymentProvider, WebhookVerificationError, type PaymentProvider, type ProviderEvent } from "../commerce/payment";
import { stockLicenceKey } from "../repositories/licences";
import { seedReferenceCatalogue } from "../repositories/catalogueSeed";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, staffChoice, TEST_KEY, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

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

const handlers = (env: Record<string, string | undefined> = ENABLED_ENV) => buildHandlers(testDeps(t.db, { env }));
const OFF_ENV = { ...ENABLED_ENV, COMMERCE_ENABLED: "false" };

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string>; origin?: string | null } = {}): Request {
  const headers: Record<string, string> = { ...(o.origin === null ? {} : { origin: o.origin ?? SITE }), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const idem = (k: string) => ({ "idempotency-key": k });
const counts = async () => ({ carts: await t.db.cart.count(), items: await t.db.cartItem.count(), orders: await t.db.order.count(), payments: await t.db.payment.count(), customers: await t.db.customer.count(), keys: await t.db.licenceInventory.count() });

async function shopper() {
  const customerId = await createCustomer(t.db, `s${Math.random()}@example.test`);
  return { customerId, as: `customer:${customerId}` };
}

// ---------- the commerce switch ----------

test("with the switch OFF every commerce endpoint refuses and the database is never touched", async () => {
  const h = handlers(OFF_ENV);
  const { as } = await shopper();
  const v = await createVariant(t.db, { key: "a" });
  const before = await counts();
  const out = await Promise.all([
    h.cartGet(req("GET", "/api/cart", { as })),
    h.cartCreate(req("POST", "/api/cart", { as, body: {} })),
    h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: v.publicId, quantity: 1 } })),
    h.cartCheck(req("GET", "/api/cart/check", { as })),
    h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("idem-key-0001") })),
    h.ordersGet(req("GET", "/api/orders", { as })),
    h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId: "o1" }, headers: idem("idem-key-0001") })),
    h.customersPost(req("POST", "/api/customers", { as: "admin:root", body: { email: "x@example.test" } })),
    h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:root", body: { orderId: "o1" } })),
    h.webhook(req("POST", "/api/payments/webhook/fake", { origin: null, body: {} }), ctx({ provider: "fake" })),
  ]);
  // every commerce action is closed; READING one's own orders (index 5) is not: it is how a customer reaches what they already bought
  assert.deepEqual(out.map((r) => r.status), [503, 503, 503, 503, 503, 200, 503, 503, 503, 503]);
  assert.deepEqual((await json(out[5])).orders, [], "with nothing bought the list is simply empty");
  assert.equal((await json(out[0])).error.code, "commerce_disabled");
  assert.deepEqual(await counts(), before);
  // The default (no COMMERCE_ENABLED at all) behaves the same.
  assert.equal((await handlers({ NEXT_PUBLIC_SITE_URL: SITE }).cartCreate(req("POST", "/api/cart", { as, body: {} }))).status, 503);
});

test("the switch needs every requirement: turning it on without payment, tax and key settings still leaves commerce off", async () => {
  const { as } = await shopper();
  const partial = { COMMERCE_ENABLED: "true", NEXT_PUBLIC_SITE_URL: SITE };
  assert.equal((await handlers(partial).cartCreate(req("POST", "/api/cart", { as, body: {} }))).status, 503);
  assert.equal(await t.db.cart.count(), 0);
});

// ---------- the full flow, switch ON (isolated test environment only) ----------

class FakeProvider implements PaymentProvider {
  key = "fake";
  created: string[] = [];
  async createCheckout(i: Parameters<PaymentProvider["createCheckout"]>[0]) {
    this.created.push(i.idempotencyKey);
    return { providerPaymentId: `prov_${i.orderNumber}`, redirectUrl: "https://pay.example.test/checkout" };
  }
  async retrievePayment() {
    return { status: "paid" as const, amountCents: 0, currency: "EUR" };
  }
  async refundPayment() {
    return { providerRefundId: "re_1" };
  }
  verifyWebhook({ rawBody, headers }: { rawBody: string; headers: Readonly<Record<string, string | undefined>> }): ProviderEvent {
    if (headers["x-signature"] !== "valid-test-signature") throw new WebhookVerificationError();
    return JSON.parse(rawBody) as ProviderEvent;
  }
}
const provider = new FakeProvider();

test("end to end: cart -> check -> order -> (no provider: refused) -> payment -> webhook -> fulfilment, all through the API", async () => {
  const h = handlers();
  const v = await createVariant(t.db, { key: "e2e", name: "E2E Product", priceCents: 10_000 });
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "TEST-E2E-KEY-1" }, TEST_KEY);
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "TEST-E2E-KEY-2" }, TEST_KEY);
  const { as, customerId } = await shopper();

  assert.equal((await h.cartCreate(req("POST", "/api/cart", { as, body: {} }))).status, 200);
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: v.publicId, quantity: 2 } }));
  assert.equal(add.status, 200);
  const cart = (await json(add)).cart;
  assert.deepEqual(cart.lines.map((l: { productId: string; quantity: number; unitPriceCents: number }) => [l.productId, l.quantity, l.unitPriceCents]), [[v.publicId, 2, 10_000]]);
  assert.deepEqual((await json(await h.cartCheck(req("GET", "/api/cart/check", { as })))).ready, true);

  // a stale price is reported, not charged
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=11000`);
  const stale = await json(await h.cartCheck(req("GET", "/api/cart/check", { as })));
  assert.deepEqual([stale.ready, stale.lines[0].status, stale.lines[0].snapshotCents, stale.lines[0].currentCents], [false, "price_changed", 10_000, 11_000]);
  const blocked = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("order-key-0001") }));
  assert.deepEqual([blocked.status, (await json(blocked)).error.code], [409, "price_changed"]);
  assert.equal(await t.db.order.count(), 0);
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=10000`);

  const created = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("order-key-0001") }));
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  assert.deepEqual([order.subtotalCents, order.taxCents, order.totalCents, order.status], [20_000, 5_000, 25_000, "pending"]);
  const replay = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("order-key-0001") }));
  assert.deepEqual([replay.status, (await json(replay)).order.id], [200, order.id]);
  assert.equal(await t.db.order.count(), 1);
  assert.equal((await json(await h.orderGet(req("GET", `/api/orders/${order.id}`, { as }), ctx({ id: order.id })))).order.items[0].productName, "E2E Product");
  assert.equal((await json(await h.ordersGet(req("GET", "/api/orders", { as })))).orders.length, 1);

  // payments: no provider is registered yet, so nothing is written
  // (a provider key that nothing implements; the built-in development fake answers only to PAYMENT_PROVIDER=fake)
  const noProvider = await handlers({ ...ENABLED_ENV, PAYMENT_PROVIDER: "stripe" }).paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id }, headers: idem("pay-key-0001") }));
  assert.deepEqual([noProvider.status, (await json(noProvider)).error.code], [503, "payments_not_configured"]);
  assert.equal(await t.db.payment.count(), 0);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "pending");

  registerPaymentProvider(provider);
  const pay = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id }, headers: idem("pay-key-0001") }));
  assert.equal(pay.status, 201);
  const payment = await json(pay);
  assert.deepEqual([payment.payment.amountCents, payment.redirectUrl], [25_000, "https://pay.example.test/checkout"]);
  const again = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id }, headers: idem("pay-key-0001") }));
  assert.deepEqual([again.status, (await json(again)).payment.id], [200, payment.payment.id]);
  assert.equal(provider.created.length, 1); // the provider was asked once
  assert.equal(await t.db.payment.count(), 1);

  // webhook
  const event: ProviderEvent = { id: "evt-e2e-1", type: "payment.paid", providerPaymentId: `prov_${order.orderNumber}`, amountCents: 25_000, currency: "EUR" };
  const hook = (body: unknown, sig = "valid-test-signature") => h.webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: { "x-signature": sig }, body: JSON.stringify(body) }), ctx({ provider: "fake" }));
  assert.equal((await hook(event, "forged")).status, 400);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "payment_pending");
  // a verified paid event pays the order and nothing else: the keys stay held until staff select and approve
  assert.deepEqual(await json(await hook(event)), { outcome: "applied", fulfilment: "awaiting_review" });
  assert.deepEqual(await json(await hook(event)), { outcome: "duplicate", fulfilment: "awaiting_review" });
  assert.equal((await hook({ ...event, id: "evt-bad", amountCents: 1 })).status, 422);
  assert.equal((await hook({ ...event, id: "evt-ghost", providerPaymentId: "prov_unknown" })).status, 404);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "paid");
  assert.equal((await json(await h.paymentGet(req("GET", `/api/payments/${payment.payment.id}`, { as }), ctx({ id: payment.payment.id })))).payment.status, "paid");

  // the manual fulfilment endpoint stays administrator-only (it is now the retry path, not the normal one)
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as, body: { orderId: order.id } }))).status, 403);
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "none", body: { orderId: order.id } }))).status, 401);
  assert.equal(await t.db.licenceAssignment.count(), 0, "the webhook assigned nothing; only the administrator's approval can");
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:root", body: { orderId: order.id } }))).status, 422, "approval without a key selection is refused");
  const done = await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:root", body: { orderId: order.id, keys: await staffChoice(t.db, order.id) } }));
  assert.equal(done.status, 200);
  const doneBody = await json(done);
  assert.deepEqual([doneBody.order.status, doneBody.already, await t.db.licenceAssignment.count()], ["fulfilled", false, 2]);
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:root", body: { orderId: "missing" } }))).status, 404);
  void customerId;
});

// ---------- security ----------

test("a malicious client cannot set price, total, tax, currency, payment status, order status or licences", async () => {
  const h = handlers();
  const v = await createVariant(t.db, { key: "sec", priceCents: 10_000 });
  const { as } = await shopper();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  const forbidden = async (r: Response, field: string) => {
    assert.equal(r.status, 400, field);
    assert.match((await json(r)).error.details.join(), new RegExp(`"${field}" is calculated by the server`));
  };
  for (const field of ["price", "unitPriceCents", "total", "totalCents", "tax", "taxCents", "currency", "status", "paymentStatus", "fulfilmentStatus", "discount"]) {
    await forbidden(await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: v.publicId, quantity: 1, [field]: 1 } })), field);
    await forbidden(await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT, [field]: 1 }, headers: idem("sec-key-00001") })), field);
    await forbidden(await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId: "o1", [field]: 1 }, headers: idem("sec-key-00001") })), field);
  }
  await forbidden(await h.cartItemPatch(req("PATCH", `/api/cart/items/${v.publicId}`, { as, body: { quantity: 1, price: 1 } }), ctx({ productId: v.publicId })), "price");
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as, body: { orderId: "o1", licence: "KEY" } }))).status, 403);
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "none", body: { orderId: "o1" } }))).status, 401);
  assert.deepEqual(await counts(), { carts: 1, items: 0, orders: 0, payments: 0, customers: 1, keys: 0 });
  // and the price a valid request gets is the database's
  const ok = await json(await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: v.publicId, quantity: 1 } })));
  assert.equal(ok.cart.lines[0].unitPriceCents, 10_000);
});

test("customers cannot reach each other's carts, orders or payments", async () => {
  const h = handlers();
  registerPaymentProvider(provider);
  const v = await createVariant(t.db, { key: "priv" });
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "TEST-PRIV-KEY-1" }, TEST_KEY); // payment starts only for an order that holds a key
  const alice = await shopper();
  const bob = await shopper();
  await h.cartCreate(req("POST", "/api/cart", { as: alice.as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as: alice.as, body: { variantId: v.publicId, quantity: 1 } }));
  const order = (await json(await h.ordersPost(req("POST", "/api/orders", { as: alice.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("alice-order-key") })))).order;
  const pay = await json(await h.paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId: order.id }, headers: idem("alice-pay-key-1") })));

  assert.equal((await h.cartGet(req("GET", "/api/cart", { as: bob.as }))).status, 404); // Bob has no cart; he does not see Alice's
  assert.equal((await h.orderGet(req("GET", `/api/orders/${order.id}`, { as: bob.as }), ctx({ id: order.id }))).status, 404);
  assert.equal((await h.paymentGet(req("GET", `/api/payments/${pay.payment.id}`, { as: bob.as }), ctx({ id: pay.payment.id }))).status, 404);
  assert.deepEqual((await json(await h.ordersGet(req("GET", "/api/orders", { as: bob.as })))).orders, []);
  const steal = await h.paymentsPost(req("POST", "/api/payments", { as: bob.as, body: { orderId: order.id }, headers: idem("bob-pay-key-001") }));
  assert.equal(steal.status, 404);
  assert.equal((await h.cartItemDelete(req("DELETE", `/api/cart/items/${v.publicId}`, { as: bob.as }), ctx({ productId: v.publicId }))).status, 404);
  assert.equal((await h.cartCheck(req("GET", "/api/cart/check", { as: bob.as }))).status, 404);
});

test("anonymous carts belong to the holder of the token; the token is returned once and only its hash is stored", async () => {
  const h = handlers();
  const v = await createVariant(t.db, { key: "anon" });
  const created = await h.cartCreate(req("POST", "/api/cart", { body: {} }));
  assert.equal(created.status, 201);
  const { token, cart } = await json(created);
  assert.match(token, /^[A-Za-z0-9_-]{20,}$/);
  assert.equal((await t.db.cart.findUniqueOrThrow({ where: { id: cart.id } })).sessionTokenHash === token, false);
  const withToken = (path: string, method = "GET", body?: unknown, tk = token) => req(method, path, { body, headers: { "x-cart-token": tk } });
  assert.equal((await h.cartItemsPost(withToken("/api/cart/items", "POST", { variantId: v.publicId, quantity: 1 }))).status, 200);
  assert.equal((await h.cartGet(withToken("/api/cart"))).status, 200);
  assert.equal((await h.cartGet(withToken("/api/cart", "GET", undefined, "x".repeat(30)))).status, 404); // wrong token
  assert.equal((await h.cartGet(req("GET", "/api/cart"))).status, 401); // no token
  assert.equal((await h.cartGet(withToken("/api/cart", "GET", undefined, "short"))).status, 401); // malformed token
  assert.equal((await h.ordersPost(withToken("/api/orders", "POST", { billingAddress: ADDRESS, consent: CONSENT }))).status, 401); // a cart token is not a customer session
});

test("request gates still run first: wrong origin, wrong content type, bad ids, missing idempotency key, malformed bodies", async () => {
  const h = handlers();
  const v = await createVariant(t.db, { key: "gates" });
  const { as } = await shopper();
  assert.equal((await h.cartItemsPost(req("POST", "/api/cart/items", { as, origin: "https://evil.example.test", body: { variantId: v.publicId } }))).status, 403);
  assert.equal((await h.cartItemsPost(req("POST", "/api/cart/items", { as, origin: null, body: { variantId: v.publicId } }))).status, 403);
  assert.equal((await h.cartItemsPost(new Request(`${SITE}/api/cart/items`, { method: "POST", headers: { origin: SITE, "x-test-session": as, "content-type": "text/plain" }, body: "x" }))).status, 400);
  assert.equal((await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "../../etc/passwd" } }))).status, 400);
  assert.equal((await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT } }))).status, 400); // no Idempotency-Key
  assert.equal((await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("short") }))).status, 400);
  assert.equal((await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: { ...ADDRESS, countryCode: "xx" }, consent: CONSENT }, headers: idem("valid-key-0001") }))).status, 400);
  assert.equal((await h.orderGet(req("GET", "/api/orders/x y", { as }), ctx({ id: "x y" }))).status, 404);
  assert.equal((await h.ordersGet(req("GET", "/api/orders?cursor=%27%3B--", { as }))).status, 400);
  assert.equal((await h.cartGet(req("POST", "/api/cart", { as }))).status, 405);
  assert.equal((await h.customersPost(req("POST", "/api/customers", { as, body: { email: "x@example.test" } }))).status, 403); // customers cannot create customers
  assert.deepEqual(await counts(), { carts: 0, items: 0, orders: 0, payments: 0, customers: 1, keys: 0 });
});

test("the reference catalogue stays non-orderable even with the switch on and a seeded database", async () => {
  await seedReferenceCatalogue(t.db, planCatalogueSync(loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!));
  const h = handlers();
  const { as } = await shopper();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  for (const id of ["ms-windows-11-pro", "adobe-photoshop", "autodesk-autocad-monthly", "jb-all-products-pack"]) {
    const r = await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: id, quantity: 1 } }));
    assert.deepEqual([r.status, (await json(r)).error.code, (await json(await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: id, quantity: 1 } })))).error.details], [422, "not_orderable", ["not_active"]], id);
  }
  assert.equal(await t.db.cartItem.count(), 0);
  assert.equal(await t.db.productVariant.count({ where: { status: "active" } }), 0);
});

// ---------- error handling and logging ----------

test("unexpected failures return a generic 500 and never leak SQL, connection strings, stack traces or secrets", async () => {
  const leaky = new Error(`select * from "Cart" where id = 'x' -- connection postgresql://admin:hunter2@db.internal:5432/prod password=hunter2 ENCRYPTION_KEY=abc`);
  leaky.stack = "Error: boom\n    at /secret/server/path.ts:1:1";
  const brokenDb = new Proxy({}, { get: () => new Proxy({}, { get: () => () => Promise.reject(leaky) }) }) as never;
  const h = buildHandlers({ ...testDeps(t.db), db: async () => brokenDb });
  const { as } = await shopper();
  const res = await h.cartGet(req("GET", "/api/cart", { as }));
  const body = await res.text();
  assert.equal(res.status, 500);
  assert.deepEqual(JSON.parse(body), { error: { code: "internal_error", message: "Something went wrong." } });
  for (const secret of ["select", "hunter2", "postgresql://", "/secret/server", "ENCRYPTION_KEY", "Cart"]) assert.equal(body.includes(secret), false, secret);
  const logged = logs.join("\n");
  assert.match(logged, /api\.unexpected_error/);
  for (const secret of ["hunter2", "postgresql://", "/secret/server", "abc"]) assert.equal(logged.includes(secret), false, `log leaks ${secret}`);
});

test("domain and database conflicts map to stable status codes: 404, 409, 422", async () => {
  const h = handlers();
  const v = await createVariant(t.db, { key: "codes" });
  const { as } = await shopper();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  assert.equal((await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-nothing", quantity: 1 } }))).status, 404);
  assert.equal((await h.cartItemPatch(req("PATCH", `/api/cart/items/${v.publicId}`, { as, body: { quantity: 2 } }), ctx({ productId: v.publicId }))).status, 404); // not in the cart
  assert.equal((await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem("empty-cart-key") }))).status, 422); // empty cart
  assert.equal((await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: v.publicId, quantity: 99 } }))).status, 200);
  assert.equal((await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: v.publicId, quantity: 1 } }))).status, 422); // 100 on one line
  const dup = await h.customersPost(req("POST", "/api/customers", { as: "admin:root", body: { email: "dup@example.test" } }));
  assert.equal(dup.status, 201);
  assert.equal((await h.customersPost(req("POST", "/api/customers", { as: "admin:root", body: { email: "dup@example.test" } }))).status, 409);
});

void NOW;
