// The checkout's server contract (A3 to A5) on real PostgreSQL through the real handlers: consent is required and recorded, the quote
// matches the order and writes nothing, the basket can be restored, and the fake provider's page path settles orders like a webhook.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { LEGAL } from "../../lib/legal";
import { setLogSink } from "../logger";
import { getOrderDetail } from "../repositories/adminCommerce";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, NOW, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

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

const shop = (env: Record<string, string | undefined> = ENABLED_ENV) => buildHandlers(testDeps(t.db, { env }));
const admin = () => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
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
async function fillCart(who: { as: string }, publicId: string, quantity: number) {
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: publicId, quantity } }));
  assert.ok([200, 201].includes(add.status));
}
const order = (who: { as: string }, key: string, body: Record<string, unknown> = { billingAddress: ADDRESS, consent: CONSENT }, h = shop()) => h.ordersPost(req("POST", "/api/orders", { as: who.as, body, headers: { "idempotency-key": key } }));
async function setup(n = 2) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", Array.from({ length: n }, (_, i) => `K1-KEY-${i + 1}`));
  const alice = await buyer("alice@example.test");
  await fillCart(alice, "test-k1", n);
  return { alice };
}
const keyStates = async () => Object.fromEntries((await t.db.licenceInventory.groupBy({ by: ["status"], _count: true })).map((g) => [g.status, g._count]));

// ---------- consent (A4) ----------

test("an order needs the current terms and withdrawal acknowledgement; each missing piece is refused with its own message", async () => {
  const { alice } = await setup();
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ billingAddress: ADDRESS }, /consent/],
    [{ billingAddress: ADDRESS, consent: {} }, /Terms of Sale/],
    [{ billingAddress: ADDRESS, consent: { termsVersion: LEGAL.termsVersion } }, /withdrawal notice/],
    [{ billingAddress: ADDRESS, consent: { termsVersion: "old-version", withdrawalVersion: LEGAL.withdrawalVersion } }, /Terms of Sale/],
    [{ billingAddress: ADDRESS, consent: { ...CONSENT, accepted: true } }, /not allowed/],
  ];
  for (const [body, pattern] of cases) {
    const res = await order(alice, "order-key-0001", body);
    assert.equal(res.status, 400);
    assert.match(JSON.stringify(await json(res)), pattern);
  }
  assert.equal(await t.db.order.count(), 0, "nothing was created");
  assert.deepEqual(await keyStates(), { available: 2 }, "and no key was held");
});

test("the consent is stored on the order: versions, server time, and the address only as a keyed hash", async () => {
  const { alice } = await setup();
  const res = await order(alice, "order-key-0001", { billingAddress: ADDRESS, consent: CONSENT }, buildHandlers(testDeps(t.db, { env: ENABLED_ENV, now: NOW })));
  assert.equal(res.status, 201);
  const row = await t.db.order.findFirstOrThrow();
  assert.deepEqual([row.termsVersion, row.withdrawalAckVersion], [LEGAL.termsVersion, LEGAL.withdrawalVersion]);
  assert.equal(row.termsAcceptedAt?.getTime(), NOW.getTime());
  assert.equal(row.withdrawalAckAt?.getTime(), NOW.getTime());
  assert.match(row.consentIpHash ?? "", /^[0-9a-f]{64}$/);

  // replaying the same key returns the same order and does not rewrite the consent
  const replay = await order(alice, "order-key-0001");
  assert.equal(replay.status, 200);
  assert.equal((await t.db.order.findFirstOrThrow()).termsAcceptedAt?.getTime(), NOW.getTime());

  // the administrator sees it, without any address
  const detail = await getOrderDetail(t.db, row.id);
  assert.deepEqual(detail?.consent && { ...detail.consent, termsAcceptedAt: undefined, withdrawalAckAt: undefined }, { termsVersion: LEGAL.termsVersion, termsAcceptedAt: undefined, withdrawalAckVersion: LEGAL.withdrawalVersion, withdrawalAckAt: undefined, ipRecorded: true });
  assert.equal(JSON.stringify(detail).includes(row.consentIpHash!), false, "the hash itself is not exposed either");
});

test("an order placed before consent existed shows no consent, not a made-up one", async () => {
  const { alice } = await setup(1);
  assert.equal((await order(alice, "order-key-0001")).status, 201);
  await t.db.order.updateMany({ data: { termsVersion: null, termsAcceptedAt: null, withdrawalAckVersion: null, withdrawalAckAt: null, consentIpHash: null } });
  assert.equal((await getOrderDetail(t.db, (await t.db.order.findFirstOrThrow()).id))?.consent, null);
});

// ---------- quote (A3) ----------

test("the quote is the order's figures: same subtotal, tax and total, and it writes nothing", async () => {
  const { alice } = await setup(2);
  const h = shop();
  const res = await h.cartQuote(req("POST", "/api/cart/quote", { as: alice.as, body: { countryCode: "XX" } }));
  assert.equal(res.status, 200);
  const { quote } = await json(res);
  assert.deepEqual([quote.subtotalCents, quote.taxCents, quote.totalCents], [20_000, 5_000, 25_000]);
  assert.equal(quote.lines.length, 1);
  assert.equal(await t.db.order.count(), 0);
  assert.deepEqual(await keyStates(), { available: 2 }, "no key is held by a quote");
  assert.equal((await t.db.cart.findFirstOrThrow()).status, "open");

  const placed = await json(await order(alice, "order-key-0001"));
  assert.deepEqual([placed.order.subtotalCents, placed.order.taxCents, placed.order.totalCents], [quote.subtotalCents, quote.taxCents, quote.totalCents]);
});

test("the quote refuses a country with no tax rule, an empty basket and anonymous callers", async () => {
  const { alice } = await setup(1);
  const h = shop();
  const zz = await h.cartQuote(req("POST", "/api/cart/quote", { as: alice.as, body: { countryCode: "ZZ" } }));
  assert.equal(zz.status, 422);
  assert.equal((await json(zz)).error.code, "tax_unavailable");
  assert.equal((await h.cartQuote(req("POST", "/api/cart/quote", { as: alice.as, body: { countryCode: "xx" } }))).status, 400);
  assert.equal((await h.cartQuote(req("POST", "/api/cart/quote", { as: alice.as, body: { countryCode: "XX", price: 1 } }))).status, 400);
  assert.equal((await h.cartQuote(req("POST", "/api/cart/quote", { body: { countryCode: "XX" } }))).status, 401);
  const bob = await buyer("bob@example.test");
  assert.equal((await json(await h.cartQuote(req("POST", "/api/cart/quote", { as: bob.as, body: { countryCode: "XX" } })))).error.code, "empty_cart");
});

test("a price that moved is reported at quote time, with the order's own error code", async () => {
  const { alice } = await setup(1);
  await t.db.variantPrice.updateMany({ data: { sellingPriceCents: 12_000 } });
  const res = await shop().cartQuote(req("POST", "/api/cart/quote", { as: alice.as, body: { countryCode: "XX" } }));
  assert.equal(res.status, 409);
  assert.equal((await json(res)).error.code, "price_changed");
});

test("commerce status lists exactly the countries the tax rules cover, and none while closed", async () => {
  const open = await json(await shop().commerceStatus(req("GET", "/api/commerce/status")));
  assert.deepEqual(open, { open: true, countries: ["XX"], paymentMethods: [{ key: "fake", label: "Test payment (development)" }] });
  const rules = JSON.stringify([{ id: "a", country: "DE", taxClass: "standard", rateBps: 100 }, { id: "b", country: "AE", taxClass: "standard", rateBps: 0 }, { id: "c", country: "DE", taxClass: "zero", rateBps: 0 }]);
  assert.deepEqual((await json(await shop({ ...ENABLED_ENV, TAX_RULES_JSON: rules }).commerceStatus(req("GET", "/api/commerce/status")))).countries, ["AE", "DE"]);
  assert.deepEqual(await json(await shop({ ...ENABLED_ENV, TAX_RULES_JSON: undefined }).commerceStatus(req("GET", "/api/commerce/status"))), { open: false, countries: [] });
});

// ---------- accepting a moved price (A3) ----------

test("after a price moves the customer must accept it: the cart keeps the old snapshot until then, and the order refuses to use it", async () => {
  const { alice } = await setup(2);
  await t.db.variantPrice.updateMany({ data: { sellingPriceCents: 12_000 } });
  const h = shop();
  const cartLine = async () => (await json(await h.cartGet(req("GET", "/api/cart", { as: alice.as })))).cart.lines[0].unitPriceCents as number;
  assert.equal(await cartLine(), 10_000, "reading the cart does not silently reprice it");
  const refused = await order(alice, "order-key-0001");
  assert.equal(refused.status, 409);
  assert.equal((await json(refused)).error.code, "price_changed");

  const accepted = await h.cartRefresh(req("POST", "/api/cart/refresh", { as: alice.as, body: {} }));
  assert.equal(accepted.status, 200);
  assert.equal((await json(accepted)).cart.lines[0].unitPriceCents, 12_000);
  assert.equal(await cartLine(), 12_000);
  const placed = await order(alice, "order-key-0002");
  assert.equal(placed.status, 201);
  assert.equal((await json(placed)).order.subtotalCents, 24_000);
});

test("accepting prices takes no client input: a body with a price is refused, and a stranger has no cart to change", async () => {
  const { alice } = await setup(1);
  const h = shop();
  assert.equal((await h.cartRefresh(req("POST", "/api/cart/refresh", { as: alice.as, body: { unitPriceCents: 1 } }))).status, 400);
  assert.equal((await h.cartRefresh(req("POST", "/api/cart/refresh", { body: {} }))).status, 401);
  const bob = await buyer("bob@example.test");
  assert.equal((await h.cartRefresh(req("POST", "/api/cart/refresh", { as: bob.as, body: {} }))).status, 404);
});

// ---------- restore basket (A5) ----------

test("returning to the basket cancels an unpaid order, frees its keys and puts the items back, once", async () => {
  const { alice } = await setup(2);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  assert.deepEqual(await keyStates(), { reserved: 2 });
  assert.equal(await t.db.cartItem.count({ where: { cart: { status: "open" } } }), 0, "the order converted the cart");

  const restore = () => shop().orderRestoreBasket(req("POST", `/api/orders/${orderId}/restore-basket`, { as: alice.as, body: {} }), ctx({ id: orderId }));
  const first = await restore();
  assert.equal(first.status, 200);
  assert.deepEqual(await json(first), { restored: 1, cancelled: true });
  assert.deepEqual(await keyStates(), { available: 2 });
  const cart = await json(await shop().cartGet(req("GET", "/api/cart", { as: alice.as })));
  assert.deepEqual(cart.cart.lines.map((l: { productId: string; quantity: number }) => [l.productId, l.quantity]), [["test-k1", 2]]);

  const again = await json(await restore());
  assert.deepEqual(again, { restored: 0, cancelled: false }, "calling it again does not double the basket");
  assert.deepEqual((await json(await shop().cartGet(req("GET", "/api/cart", { as: alice.as })))).cart.lines[0].quantity, 2);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("restoring leaves an order with a payment in flight alone, but brings its items back (while a spare key exists to sell)", async () => {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", ["K1-KEY-1", "K1-KEY-2"]);
  const alice = await buyer("alice@example.test");
  await fillCart(alice, "test-k1", 1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(pay.status, 201);
  const out = await json(await shop().orderRestoreBasket(req("POST", `/api/orders/${orderId}/restore-basket`, { as: alice.as, body: {} }), ctx({ id: orderId })));
  assert.deepEqual(out, { restored: 1, cancelled: false });
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "payment_pending");
  assert.deepEqual(await keyStates(), { available: 1, reserved: 1 }, "the payment still holds its key");
});

test("while a payment holds the LAST key, the product cannot go back into the basket (it is out of stock until the hold ends)", async () => {
  const { alice } = await setup(1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  assert.equal((await shop().paymentsPost(req("POST", "/api/payments", { as: alice.as, body: { orderId }, headers: { "idempotency-key": "pay-key-0001" } }))).status, 201);
  const out = await json(await shop().orderRestoreBasket(req("POST", `/api/orders/${orderId}/restore-basket`, { as: alice.as, body: {} }), ctx({ id: orderId })));
  assert.deepEqual(out, { restored: 0, cancelled: false });
});

test("a paid order cannot be returned to the basket, and someone else's order is a 404", async () => {
  const { alice } = await setup(1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  await t.db.order.update({ where: { id: orderId }, data: { status: "paid", paymentStatus: "paid" } });
  const restore = (who: { as: string }) => shop().orderRestoreBasket(req("POST", `/api/orders/${orderId}/restore-basket`, { as: who.as, body: {} }), ctx({ id: orderId }));
  assert.equal((await restore(alice)).status, 409);
  const mallory = await buyer("mallory@example.test");
  assert.equal((await restore(mallory)).status, 404);
});

// ---------- payment page path ----------

async function startPayment(who: { as: string }, orderId: string) {
  const res = await shop().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(res.status, 201);
  return (await json(res)).redirectUrl as string;
}

test("starting a payment returns the fake provider's page with same-site return addresses", async () => {
  const { alice } = await setup(1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  const url = new URL(await startPayment(alice, orderId));
  assert.equal(url.origin, SITE);
  assert.equal(url.pathname, "/dev/fake-checkout");
  assert.match(url.searchParams.get("payment") ?? "", /^fake_pay_[0-9a-f]{24}$/);
  assert.equal(url.searchParams.get("success"), `${SITE}/checkout/return?order=${orderId}`);
  assert.equal(url.searchParams.get("cancel"), `${SITE}/checkout?cancelled=${orderId}`);
});

test("the fake page's 'pay' settles the order exactly like a webhook: paid and waiting for staff, key held and not delivered; staff then deliver it", async () => {
  const { alice } = await setup(1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  const providerPaymentId = new URL(await startPayment(alice, orderId)).searchParams.get("payment")!;
  const res = await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }));
  assert.equal(res.status, 200);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.deepEqual(await keyStates(), { reserved: 1 }, "held for the order, not assigned: payment never delivers");
  // pressing it again changes nothing
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  assert.deepEqual(await keyStates(), { reserved: 1 });
  assert.equal((await staffFulfil(t.db, orderId)).ok, true);
  assert.deepEqual(await keyStates(), { assigned: 1 });
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a declined card fails the order and gives the key back", async () => {
  const { alice } = await setup(1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  const providerPaymentId = new URL(await startPayment(alice, orderId)).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "failed" } }))).status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "failed");
  assert.deepEqual(await keyStates(), { available: 1 });
  assert.deepEqual(await inventoryViolations(t), []);
});

test("the fake payment endpoint does not exist in production or beside a real provider, and refuses malformed or unknown payments", async () => {
  const { alice } = await setup(1);
  const orderId = (await json(await order(alice, "order-key-0001"))).order.id as string;
  const providerPaymentId = new URL(await startPayment(alice, orderId)).searchParams.get("payment")!;
  const call = (env: Record<string, string | undefined>, body: unknown) => shop(env).devFakePayment(req("POST", "/api/dev/fake-payment", { body }));
  assert.equal((await call({ ...ENABLED_ENV, NODE_ENV: "production" }, { providerPaymentId, outcome: "paid" })).status, 404);
  assert.equal((await call({ ...ENABLED_ENV, PAYMENT_PROVIDER: "stripe" }, { providerPaymentId, outcome: "paid" })).status, 404);
  assert.equal((await call(ENABLED_ENV, { providerPaymentId: "nope", outcome: "paid" })).status, 400);
  assert.equal((await call(ENABLED_ENV, { providerPaymentId, outcome: "refunded" })).status, 400);
  assert.equal((await call(ENABLED_ENV, { providerPaymentId: `fake_pay_${"0".repeat(24)}`, outcome: "paid" })).status, 404);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus, "pending", "none of those changed the order");
});

// ---------- verified email (B4) ----------

test("an unverified customer cannot place an order or start a payment: 403 with a message, and nothing is reserved or created", async () => {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", ["K1-KEY-1", "K1-KEY-2"]);
  const dan = { id: await createCustomer(t.db, "dan@example.test", { verified: false }), as: "" };
  dan.as = `customer:${dan.id}`;
  await fillCart(dan, "test-k1", 1);
  const refused = await order(dan, "order-key-0001");
  assert.equal(refused.status, 403);
  const body = await json(refused);
  assert.equal(body.error.code, "email_not_verified");
  assert.match(body.error.message, /Verify your email/);
  assert.equal(await t.db.order.count(), 0);
  assert.deepEqual(await keyStates(), { available: 2 }, "no key was held for an unproven address");

  // verified: the same request works
  await t.db.customer.update({ where: { id: dan.id }, data: { emailVerifiedAt: NOW } });
  const placed = await order(dan, "order-key-0001");
  assert.equal(placed.status, 201);
  const orderId = (await json(placed)).order.id as string;

  // and the payment gate checks again (an address can be un-verified, e.g. changed): 403, no payment row
  await t.db.customer.update({ where: { id: dan.id }, data: { emailVerifiedAt: null } });
  const pay = await shop().paymentsPost(req("POST", "/api/payments", { as: dan.as, body: { orderId }, headers: { "idempotency-key": "pay-key-0001" } }));
  assert.equal(pay.status, 403);
  assert.equal((await json(pay)).error.code, "email_not_verified");
  assert.equal(await t.db.payment.count(), 0);
});

// ---------- fraud limits (C6) ----------

const capped = (first: string | undefined, daily: string | undefined) => ({ ...ENABLED_ENV, FRAUD_FIRST_ORDER_CAP_CENTS: first, FRAUD_DAILY_SPEND_CAP_CENTS: daily });

test("a first order above the configured cap is refused with a specific message; a smaller one, or any order after a paid one, is fine", async () => {
  const { alice } = await setup(2); // two units = 25,000 with tax
  const h = shop(capped("20000", undefined));
  const refused = await order(alice, "order-key-0001", { billingAddress: ADDRESS, consent: CONSENT }, h);
  assert.equal(refused.status, 422);
  const body = await json(refused);
  assert.equal(body.error.code, "spend_limit");
  assert.match(JSON.stringify(body), /first_order/);
  assert.equal(await t.db.order.count(), 0);
  assert.deepEqual(await keyStates(), { available: 2 });

  // one unit (12,500) is under the cap
  await h.cartItemsPost(req("POST", "/api/cart/items", { as: alice.as, body: { variantId: "test-k1", quantity: 1 } })); // now 3 in the cart: remove down to 1
  await h.cartItemPatch(req("PATCH", "/api/cart/items/test-k1", { as: alice.as, body: { quantity: 1 } }), ctx({ productId: "test-k1" }));
  const ok = await order(alice, "order-key-0002", { billingAddress: ADDRESS, consent: CONSENT }, h);
  assert.equal(ok.status, 201, JSON.stringify(await json(ok)));

  // once the customer has a PAID order the first-order cap no longer applies
  const orderId = (await json(ok)).order.id as string;
  await t.db.order.update({ where: { id: orderId }, data: { status: "paid", paymentStatus: "paid" } });
  await fillCart(alice, "test-k1", 1);
  const again = await order(alice, "order-key-0003", { billingAddress: ADDRESS, consent: CONSENT }, h);
  assert.equal(again.status, 201, JSON.stringify(await json(again)));
});

test("the daily spend cap counts the last 24 hours of live orders, ignores failed and cancelled ones, and expires after a day", async () => {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", ["K1-KEY-1", "K1-KEY-2", "K1-KEY-3"]);
  const alice = await buyer("alice@example.test");
  const env = capped(undefined, "20000");
  const placeAt = async (key: string, now: Date) => {
    const h = buildHandlers(testDeps(t.db, { env, now }));
    await h.cartClear(req("DELETE", "/api/cart", { as: alice.as })); // a refused attempt leaves its item behind
    await fillCart(alice, "test-k1", 1);
    return order(alice, key, { billingAddress: ADDRESS, consent: CONSENT }, h);
  };
  const first = await placeAt("order-key-0001", NOW);
  assert.equal(first.status, 201); // 12,500 of 20,000
  const second = await placeAt("order-key-0002", new Date(NOW.getTime() + 60_000));
  assert.equal(second.status, 422);
  assert.match(JSON.stringify(await json(second)), /daily/);

  // cancelling the first frees the allowance
  const firstId = (await json(first)).order.id as string;
  assert.equal((await shop(env).orderCancelPost(req("POST", `/api/orders/${firstId}/cancel`, { as: alice.as, body: {} }), ctx({ id: firstId }))).status, 200);
  assert.equal((await placeAt("order-key-0003", new Date(NOW.getTime() + 120_000))).status, 201);

  // 25 hours later the earlier order no longer counts
  const later = await placeAt("order-key-0004", new Date(NOW.getTime() + 25 * 3_600_000));
  assert.equal(later.status, 201, JSON.stringify(await json(later)));
});

test("no limit is configured by default, and a malformed limit turns commerce off with a reason instead of being ignored", async () => {
  const { alice } = await setup(2);
  assert.equal((await order(alice, "order-key-0001")).status, 201, "unset = unlimited");
  const status = async (env: Record<string, string | undefined>) => (await json(await shop(env).commerceStatus(req("GET", "/api/commerce/status")))).open;
  assert.equal(await status(capped("abc", undefined)), false);
  assert.equal(await status(capped(undefined, "0")), false);
  assert.equal(await status(capped("20000", "50000")), true);
});
