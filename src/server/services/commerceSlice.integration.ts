// The first complete backend commerce vertical slice, driven through the REAL route handlers against a real
// PostgreSQL, with the product "windows-11-home" taken from the approved reference catalogue:
//
//   promote -> own stock -> price -> import fake keys -> cart -> order (key reserved) -> payment -> SIGNED webhook
//   -> automatic fulfilment -> licence list -> authenticated reveal -> delivered -> audit
//
// The payment provider is the in-process FAKE (it moves no money and is refused in production). Every key below is an
// obviously fake test string that exists only inside this throw-away database. No real licence key is used anywhere.

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { resolvePaymentProvider } from "../commerce/providers";
import { decryptSecret } from "../commerce/security";
import { seedReferenceCatalogue } from "../repositories/catalogueSeed";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, ENABLED_ENV, NOW, SITE, TEST_KEY, staffFulfil, testDeps } from "../testing/fixtures";
import { buildAuthHandlers } from "./authHandlers";
import { buildHandlers } from "./handlers";

const SLUG = "windows-11-home";
const KEYS = ["TEST-WIN11-HOME-0001", "TEST-WIN11-HOME-0002", "TEST-WIN11-HOME-0003"];
const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });

let t: TestDatabase;
const logs: string[] = [];
let data: ReturnType<typeof loadApprovedCatalogue>;

before(async () => {
  t = await startTestDatabase();
  setLogSink((line) => logs.push(line));
  data = loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"));
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  logs.length = 0;
  await seedReferenceCatalogue(t.db, planCatalogueSync(data!));
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

// ---------- helpers ----------

type Env = Record<string, string | undefined>;
const admin = (env: Env = ENABLED_ENV, session: { kind: "admin"; id: string; role: "admin" | "super_admin" } = { kind: "admin", id: "test-admin", role: "super_admin" }) => buildAdminApi(testDeps(t.db, { env, session }) as never);
const shop = (env: Env = ENABLED_ENV) => buildHandlers(testDeps(t.db, { env }));
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string>; origin?: boolean } = {}): Request {
  const headers: Record<string, string> = { ...(o.origin === false ? {} : { origin: SITE }), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const idem = (k: string) => ({ "idempotency-key": k });

async function productId(): Promise<string> {
  return (await t.db.productVariant.findUniqueOrThrow({ where: { slug: SLUG }, select: { id: true } })).id;
}

/** Everything an administrator does to make the product sellable, through the real admin API. Returns the product ids. */
async function makeSellable(keys: string[] = KEYS) {
  const a = admin();
  const id = await productId();
  const step = async (label: string, res: Response, ok = [200, 201]) => {
    assert.ok(ok.includes(res.status), `${label}: ${res.status} ${JSON.stringify(await res.clone().json())}`);
    return res;
  };
  await step("promote", await a.productPromotePost(req("POST", `/api/admin/products/${id}/promote`, { body: { confirm: SLUG } }), ctx({ id })));
  await step("tax class", await a.productPatch(req("PATCH", `/api/admin/products/${id}`, { body: { taxClass: "standard", region: "WW" } }), ctx({ id })));
  await step("price", await a.productPricePost(req("POST", `/api/admin/products/${id}/price`, { body: { currency: "EUR", referencePriceCents: null, sellingPriceCents: 12_900, listPriceCents: null, taxInclusive: false } }), ctx({ id })));
  await step("own stock", await a.ownStockPost(req("POST", `/api/admin/products/${id}/own-stock`, { body: { attestation: true } }), ctx({ id })));
  if (keys.length) {
    const csv = ["product,license_key,region", ...keys.map((k) => `${SLUG},${k},`)].join("\n");
    await step("import", await a.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } })));
  }
  await step("availability", await a.productAvailabilityPost(req("POST", `/api/admin/products/${id}/availability`, { body: { availability: "in_stock" } }), ctx({ id })));
  await step("activate", await a.productPatch(req("PATCH", `/api/admin/products/${id}`, { body: { status: "active" } }), ctx({ id })));
  return { id, publicId: (await t.db.productVariant.findUniqueOrThrow({ where: { id }, select: { catalogueProductId: true } })).catalogueProductId };
}

async function customer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}

/** Cart -> order for one unit. Returns the order response. */
async function placeOrder(who: { as: string }, publicId: string, key: string, h = shop()) {
  assert.ok([200, 201].includes((await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }))).status));
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: publicId, quantity: 1 } }));
  if (![200, 201].includes(add.status)) return add;
  return h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem(key) }));
}

async function startPayment(who: { as: string }, orderId: string, key: string, h = shop()) {
  const res = await h.paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId }, headers: idem(key) }));
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: "desc" } });
  return { res, payment };
}

function webhook(type: "payment.paid" | "payment.failed", payment: { providerPaymentId: string | null; amountCents: number; currency: string }, tweak: (e: { rawBody: string; headers: Record<string, string> }) => { rawBody: string; headers: Record<string, string> } = (e) => e, h = shop()) {
  const signed = tweak(fake.signEvent({ type, providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency, ...(type === "payment.failed" ? { failureCode: "card_declined" } : {}) }));
  return h.webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
}

// =============================== the slice ===============================

test("promote -> own stock -> keys -> order -> pay -> signed webhook -> staff select the key and approve -> list -> reveal -> delivered -> audit", async () => {
  const before = await t.db.productVariant.findUniqueOrThrow({ where: { slug: SLUG } });
  assert.equal(before.origin, "reference");
  const { id, publicId } = await makeSellable();

  // Promotion kept the same record: same id and slug, no second product.
  const after = await t.db.productVariant.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([after.id, after.slug, after.origin, after.status], [before.id, SLUG, "commercial", "active"]);
  assert.equal(await t.db.productVariant.count({ where: { slug: { startsWith: SLUG } } }), 1);

  // Keys are encrypted at rest, fingerprinted, recorded against the internal supplier, and available.
  const stocked = await t.db.licenceInventory.findMany({ where: { variantId: id }, include: { supplier: true } });
  assert.equal(stocked.length, 3);
  assert.ok(stocked.every((k) => k.status === "available" && k.supplier?.type === "internal" && k.supplier.slug === "licensehub-own-stock" && k.supplierProductId));
  assert.equal(new Set(stocked.map((k) => k.keyFingerprint)).size, 3);
  assert.ok(stocked.every((k) => KEYS.every((p) => !k.keyCiphertext.includes(p)) && KEYS.includes(decryptSecret(k.keyCiphertext, TEST_KEY))));

  // Order: the key is reserved NOW, for this order item, for 15 minutes.
  const buyer = await customer("buyer@example.test");
  const order = await placeOrder(buyer, publicId, "order-key-0001");
  assert.equal(order.status, 201, JSON.stringify(await order.clone().json()));
  const orderId = (await json(order)).order.id as string;
  const reserved = await t.db.licenceInventory.findMany({ where: { status: "reserved" } });
  assert.equal(reserved.length, 1);
  assert.equal(reserved[0].reservedUntil!.getTime(), NOW.getTime() + 15 * 60_000);
  const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId } });
  assert.equal(reserved[0].reservedForOrderItemId, item.id);

  // Payment through the fake provider.
  const { res, payment } = await startPayment(buyer, orderId, "pay-key-00001");
  assert.ok(((await json(res)).redirectUrl as string).startsWith("https://shop.example.test/dev/fake-checkout?payment=fake_pay_"));
  assert.equal(payment.status, "pending");

  // The signed webhook: verified and applied. Payment NEVER selects or delivers a key: the order waits for a person.
  const hook = await webhook("payment.paid", payment);
  assert.equal(hook.status, 200);
  const hookBody = await json(hook);
  assert.deepEqual([hookBody.outcome, hookBody.fulfilment], ["applied", "awaiting_review"]);
  const paid = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([paid.status, paid.paymentStatus, paid.fulfilmentStatus], ["paid", "paid", "unfulfilled"]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "paid");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: reserved[0].id } })).status, "reserved", "still only held");
  // Staff review the order, explicitly select the key and approve.
  assert.equal((await staffFulfil(t.db, orderId)).ok, true);
  const done = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([done.status, done.paymentStatus, done.fulfilmentStatus], ["fulfilled", "paid", "fulfilled"]);
  assert.equal(await t.db.licenceAssignment.count(), 1);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: reserved[0].id } })).status, "assigned");

  // The customer sees the licence exists, but the list never carries a key.
  const list = await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: buyer.as }), ctx({ id: orderId }));
  assert.equal(list.status, 200);
  const listText = await list.text();
  assert.equal(KEYS.some((k) => listText.includes(k)) || listText.includes("keyCiphertext") || listText.includes("keyFingerprint"), false);
  const listed = JSON.parse(listText) as { items: { licences: { id: string; status: string }[] }[] };
  assert.deepEqual(listed.items[0].licences.map((l) => l.status), ["assigned"]);
  const assignmentId = listed.items[0].licences[0].id;

  // The order endpoint a customer already had does not leak keys either.
  const orderView = await (await shop().orderGet(req("GET", `/api/orders/${orderId}`, { as: buyer.as }), ctx({ id: orderId }))).text();
  assert.equal(KEYS.some((k) => orderView.includes(k)), false);

  // The deliberate reveal: authenticated, returns the key once asked, marks it delivered, and is recorded.
  const reveal = await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignmentId}/reveal`, { as: buyer.as, body: {} }), ctx({ id: orderId, assignmentId }));
  assert.equal(reveal.status, 200);
  const revealed = (await json(reveal)).licenceKey as string;
  assert.ok(KEYS.includes(revealed));
  assert.equal(reveal.headers.get("cache-control"), "no-store");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: reserved[0].id } })).status, "delivered");
  assert.ok((await t.db.licenceAssignment.findUniqueOrThrow({ where: { inventoryId: reserved[0].id } })).deliveredAt);
  const access = await t.db.licenceAccessLog.findMany();
  assert.deepEqual(access.map((a) => [a.customerId, a.orderId, a.assignmentId, a.action]), [[buyer.id, orderId, assignmentId, "reveal"]]);

  // Audit: every administrative step is on record, none of them with a key in it.
  const actions = (await t.db.adminAuditLog.findMany({ select: { action: true } })).map((a) => a.action);
  for (const a of ["product.promote", "stock.own", "supplier.create", "supplier.agreement", "mapping.create", "licence.import", "price.set", "product.status", "product.availability"]) assert.ok(actions.includes(a), `audit has ${a}`);
  const everything = JSON.stringify(await t.db.adminAuditLog.findMany()) + JSON.stringify(access) + logs.join("\n");
  assert.equal(KEYS.some((k) => everything.includes(k)) || everything.includes(revealed), false, "no raw key in the audit log, access log or application logs");
});

test("a duplicate webhook is processed once: one payment event, one fulfilment, one assignment", async () => {
  const { publicId } = await makeSellable();
  const buyer = await customer("dup@example.test");
  const orderId = (await json(await placeOrder(buyer, publicId, "order-key-0002"))).order.id as string;
  const { payment } = await startPayment(buyer, orderId, "pay-key-00002");
  const signed = fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency });
  const send = () => shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
  const first = await json(await send());
  const second = await json(await send());
  assert.deepEqual([first.outcome, first.fulfilment], ["applied", "awaiting_review"]);
  assert.deepEqual([second.outcome, second.fulfilment], ["duplicate", "awaiting_review"]);
  assert.equal(await t.db.paymentWebhookEvent.count(), 1);
  assert.equal(await t.db.licenceAssignment.count(), 0, "neither delivery assigns anything");
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId, toStatus: "paid" } }), 1);
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId, toStatus: "fulfilled" } }), 0);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true, "approving twice is idempotent");
  assert.equal(await t.db.licenceAssignment.count(), 1);
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId, toStatus: "fulfilled" } }), 1);
});

test("webhook security: unsigned, tampered, wrong-secret and wrong-amount deliveries change nothing", async () => {
  const { publicId } = await makeSellable();
  const buyer = await customer("sec@example.test");
  const orderId = (await json(await placeOrder(buyer, publicId, "order-key-0003"))).order.id as string;
  const { payment } = await startPayment(buyer, orderId, "pay-key-00003");
  const post = async (e: { rawBody: string; headers: Record<string, string> }) => (await shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: e.headers, body: e.rawBody }), ctx({ provider: "fake" }))).status;
  const good = fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency });
  assert.equal(await post({ rawBody: good.rawBody, headers: { "content-type": "application/json" } }), 400, "unsigned");
  assert.equal(await post({ rawBody: good.rawBody.replace(String(payment.amountCents), "1"), headers: good.headers }), 400, "tampered body");
  assert.equal(await post(createFakePaymentProvider({ webhookSecret: "some-other-secret" }).signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency })), 400, "wrong secret");
  // Correctly signed, but for the wrong amount: refused as a mismatch, nothing is paid or fulfilled.
  assert.equal(await post(fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents - 1, currency: payment.currency, id: "evt_fake_wrong_amount" })), 422);
  assert.equal(await post(fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: "USD", id: "evt_fake_wrong_currency" })), 422);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([o.status, o.paymentStatus, o.fulfilmentStatus], ["payment_pending", "pending", "unfulfilled"]);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  // The genuine event still works afterwards.
  assert.equal(await post(good), 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "paid");
});

test("two buyers racing for the last key: exactly one gets it, nobody is double-sold", async () => {
  const { publicId } = await makeSellable([KEYS[0]]);
  const a = await customer("race-a@example.test");
  const b = await customer("race-b@example.test");
  const h = shop();
  for (const who of [a, b]) {
    assert.ok([200, 201].includes((await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }))).status));
    assert.ok([200, 201].includes((await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: publicId, quantity: 1 } }))).status));
  }
  const results = await Promise.all([a, b].map((who, i) => h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: idem(`race-key-000${i}`) }))));
  assert.equal(results.filter((r) => r.status === 201).length, 1, "exactly one order is created");
  const loser = results.find((r) => r.status !== 201)!;
  // Depending on timing the loser is stopped by the orderability check (key already reserved: 422) or by the reservation itself (409).
  assert.ok([409, 422].includes(loser.status));
  assert.ok(["insufficient_stock", "not_orderable"].includes((await json(loser)).error.code));
  assert.equal(await t.db.order.count(), 1, "the losing order was rolled back, not left behind");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1);
  // The winner pays and gets the key; there is still exactly one assignment of it.
  const winnerOrder = await t.db.order.findFirstOrThrow();
  const winner = [a, b].find((w) => w.id === winnerOrder.customerId)!;
  const { payment } = await startPayment(winner, winnerOrder.id, "pay-key-00004");
  assert.equal((await webhook("payment.paid", payment)).status, 200);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await staffFulfil(t.db, winnerOrder.id)).ok, true);
  assert.equal(await t.db.licenceAssignment.count(), 1);
  // The loser's cart is intact, so they can retry later.
  assert.equal(await t.db.cart.count({ where: { status: "open" } }), 1);
});

test("a failed payment fails the order, releases the reserved key, and the customer can try again with a new order", async () => {
  const { publicId } = await makeSellable([KEYS[0]]);
  const buyer = await customer("fail@example.test");
  const first = await json(await placeOrder(buyer, publicId, "order-key-0005"));
  const { payment } = await startPayment(buyer, first.order.id, "pay-key-00005");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1);

  const hook = await webhook("payment.failed", payment);
  assert.equal(hook.status, 200);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: first.order.id } });
  assert.deepEqual([o.status, o.paymentStatus], ["failed", "failed"]);
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "failed");
  const key = await t.db.licenceInventory.findFirstOrThrow();
  assert.deepEqual([key.status, key.reservedForOrderItemId, key.reservedUntil], ["available", null, null]);
  assert.equal(await t.db.licenceAssignment.count(), 0);

  // Retry: a new cart, a new order, the same key can be reserved again and sold.
  const retry = await placeOrder(buyer, publicId, "order-key-0006");
  assert.equal(retry.status, 201);
  const retryId = (await json(retry)).order.id as string;
  assert.notEqual(retryId, first.order.id);
  const second = await startPayment(buyer, retryId, "pay-key-00006");
  assert.equal((await webhook("payment.paid", second.payment)).status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: retryId } })).status, "paid");
  assert.equal((await staffFulfil(t.db, retryId)).ok, true);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: retryId } })).status, "fulfilled");
});

test("no stock: a product whose keys are all taken cannot be added or ordered, and no payment is created", async () => {
  const { publicId } = await makeSellable([KEYS[0]]);
  const a = await customer("first@example.test");
  const b = await customer("late@example.test");
  assert.equal((await placeOrder(a, publicId, "order-key-0007")).status, 201); // takes (reserves) the only key
  const late = await placeOrder(b, publicId, "order-key-0008");
  assert.equal(late.status, 422);
  assert.equal((await json(late)).error.code, "not_orderable");
  assert.equal(await t.db.order.count({ where: { customerId: b.id } }), 0);
  assert.equal(await t.db.payment.count(), 0);
});

test("unauthorised access: another customer, or nobody, learns nothing about a licence; refusals are recorded", async () => {
  const { publicId } = await makeSellable();
  const owner = await customer("owner@example.test");
  const intruder = await customer("intruder@example.test");
  const orderId = (await json(await placeOrder(owner, publicId, "order-key-0010"))).order.id as string;
  const { payment } = await startPayment(owner, orderId, "pay-key-00010");
  await webhook("payment.paid", payment);
  await staffFulfil(t.db, orderId);
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();
  const h = shop();

  const listReal = await h.licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: intruder.as }), ctx({ id: orderId }));
  const listFake = await h.licencesGet(req("GET", "/api/orders/doesnotexist12345/licences", { as: intruder.as }), ctx({ id: "doesnotexist12345" }));
  assert.equal(listReal.status, 404);
  assert.deepEqual(await json(listReal), await json(listFake), "a real order and a non-existent one look identical");

  const revealReal = await h.licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: intruder.as, body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
  const revealFake = await h.licenceReveal(req("POST", "/api/orders/doesnotexist12345/licences/alsonotreal123456/reveal", { as: intruder.as, body: {} }), ctx({ id: "doesnotexist12345", assignmentId: "alsonotreal123456" }));
  assert.equal(revealReal.status, 404);
  assert.deepEqual(await json(revealReal), await json(revealFake));
  // The owner's own order id with someone else's (or a made-up) assignment id is equally refused.
  const mixed = await h.licenceReveal(req("POST", `/api/orders/${orderId}/licences/alsonotreal123456/reveal`, { as: owner.as, body: {} }), ctx({ id: orderId, assignmentId: "alsonotreal123456" }));
  assert.equal(mixed.status, 404);

  // No session at all: 401, and nothing is revealed or recorded.
  const anon = await h.licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: "none", body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
  assert.equal(anon.status, 401);
  // An administrator session is not a customer session.
  const adminTry = await h.licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: "admin:test-admin", body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
  assert.equal(adminTry.status, 403);

  assert.equal(await t.db.licenceInventory.count({ where: { status: "delivered" } }), 0, "nothing was marked delivered by a refused attempt");
  const denied = await t.db.licenceAccessLog.findMany({ orderBy: { createdAt: "asc" } });
  assert.deepEqual([...new Set(denied.map((d) => d.action))], ["reveal_denied"]);
  assert.deepEqual([...new Set(denied.map((d) => d.customerId))].sort(), [intruder.id, owner.id].sort());
});

test("revealing is rate-limited per customer and every attempt is recorded; keys never reach the logs", async () => {
  const { publicId } = await makeSellable();
  const owner = await customer("limit@example.test");
  const orderId = (await json(await placeOrder(owner, publicId, "order-key-0011"))).order.id as string;
  const { payment } = await startPayment(owner, orderId, "pay-key-00011");
  await webhook("payment.paid", payment);
  await staffFulfil(t.db, orderId);
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();
  const limited = { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify({ reveal: { limit: 3, windowSec: 600 } }) };
  const h = shop(limited);
  const reveal = () => h.licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: owner.as, body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) statuses.push((await reveal()).status);
  assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
  const blocked = await reveal();
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  assert.equal(JSON.stringify(await json(blocked)).includes("TEST-WIN11"), false);
  assert.equal(await t.db.licenceAccessLog.count({ where: { action: "reveal" } }), 3, "only allowed reveals are recorded as reveals; blocked ones never reached the key");
  assert.equal(logs.join("\n").includes("TEST-WIN11"), false);
  // Another customer has their own budget.
  const other = await customer("limit2@example.test");
  assert.equal((await h.licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: other.as, body: {} }), ctx({ id: orderId, assignmentId: assignment.id }))).status, 404);
});

test("rate limits also protect sign-in and starting a payment; the counters hold hashes, not identities", async () => {
  const limited = { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify({ login: { limit: 3, windowSec: 900 }, payment: { limit: 2, windowSec: 600 } }) };
  const auth = buildAuthHandlers(testDeps(t.db, { env: limited }));
  const attempt = (ip: string) => auth.login(req("POST", "/api/auth/login", { body: { email: "nobody@example.test", password: "wrong password here" }, headers: { "x-forwarded-for": ip } }));
  assert.deepEqual([(await attempt("203.0.113.9")).status, (await attempt("203.0.113.9")).status, (await attempt("203.0.113.9")).status, (await attempt("203.0.113.9")).status], [401, 401, 401, 429]);
  assert.equal((await attempt("203.0.113.10")).status, 401, "a different address has its own budget");
  const adminLogin = await auth.adminLogin(req("POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: "wrong password here" }, headers: { "x-forwarded-for": "203.0.113.9" } }));
  assert.equal(adminLogin.status, 401, "admin sign-in has its OWN budget: a customer-side flood from one address cannot lock administrators out");
  const adminLimited = buildAuthHandlers(testDeps(t.db, { env: { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify({ adminLogin: { limit: 1, windowSec: 900 } }) } }));
  const adminAttempt = () => adminLimited.adminLogin(req("POST", "/api/admin/auth/login", { body: { email: "root@example.test", password: "wrong password here" }, headers: { "x-forwarded-for": "203.0.113.77" } }));
  assert.deepEqual([(await adminAttempt()).status, (await adminAttempt()).status], [401, 429], "and the adminLogin limiter is configurable like the others");
  // The client controls every X-Forwarded-For entry left of the one the trusted proxy appended: forging them changes nothing.
  assert.equal((await attempt("198.51.100.77, 203.0.113.9")).status, 429, "a forged leading entry does not open a fresh bucket");
  const buckets = JSON.stringify(await t.db.rateLimitBucket.findMany());
  assert.equal(buckets.includes("203.0.113") || buckets.includes("nobody@example.test"), false);

  const { publicId } = await makeSellable();
  const buyer = await customer("pay-limit@example.test");
  const orderId = (await json(await placeOrder(buyer, publicId, "order-key-0012"))).order.id as string;
  const h = shop(limited);
  const start = (k: string) => h.paymentsPost(req("POST", "/api/payments", { as: buyer.as, body: { orderId }, headers: idem(k) }));
  assert.deepEqual([(await start("pay-key-00012")).status, (await start("pay-key-00012")).status, (await start("pay-key-00013")).status], [201, 200, 429]);
});

test("sign-in is also limited per email, so rotating addresses does not allow unlimited guesses at one account", async () => {
  const limited = { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify({ account: { limit: 2, windowSec: 900 } }) };
  const auth = buildAuthHandlers(testDeps(t.db, { env: limited }));
  const attempt = (email: string, ip: string) => auth.login(req("POST", "/api/auth/login", { body: { email, password: "wrong password here" }, headers: { "x-forwarded-for": ip } }));
  const statuses = [];
  for (const ip of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) statuses.push((await attempt("target@example.test", ip)).status);
  assert.deepEqual(statuses, [401, 401, 429]);
  assert.equal((await attempt("someone-else@example.test", "192.0.2.3")).status, 401, "other accounts are unaffected");
  const admin = await auth.adminLogin(req("POST", "/api/admin/auth/login", { body: { email: "target@example.test", password: "wrong password here" }, headers: { "x-forwarded-for": "192.0.2.4" } }));
  assert.equal(admin.status, 401, "the customer and administrator account budgets are separate");
});

test("registration and password reset are rate-limited too", async () => {
  const limited = { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify({ register: { limit: 1, windowSec: 3600 }, password: { limit: 1, windowSec: 3600 } }) };
  const auth = buildAuthHandlers(testDeps(t.db, { env: limited }));
  const reg = (email: string) => auth.register(req("POST", "/api/auth/register", { body: { email, name: "T", password: "a long enough passphrase 1" }, headers: { "x-forwarded-for": "198.51.100.1" } }));
  assert.equal((await reg("a@example.test")).status < 429, true);
  assert.equal((await reg("b@example.test")).status, 429);
  const forgot = () => auth.forgotPassword(req("POST", "/api/auth/forgot-password", { body: { email: "a@example.test" }, headers: { "x-forwarded-for": "198.51.100.1" } }));
  assert.equal((await forgot()).status < 429, true);
  assert.equal((await forgot()).status, 429);
});

test("a payment that succeeds when the key has gone leaves the order paid and waiting; staff cannot approve with no key to select, and can once stock is added", async () => {
  const { publicId, id } = await makeSellable([KEYS[0]]);
  const buyer = await customer("short@example.test");
  const orderId = (await json(await placeOrder(buyer, publicId, "order-key-0013"))).order.id as string;
  const { payment } = await startPayment(buyer, orderId, "pay-key-00013");
  // Simulate the key being lost after the order was placed (e.g. found invalid by the supplier).
  await t.db.licenceInventory.updateMany({ data: { status: "invalid", reservedForOrderItemId: null, reservedUntil: null } });
  const hook = await json(await webhook("payment.paid", payment));
  assert.deepEqual([hook.outcome, hook.fulfilment], ["applied", "awaiting_review"]);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.equal(o.paymentStatus, "paid");
  assert.equal(o.fulfilmentStatus, "unfulfilled", "still waiting for a person; visible in the review queue");
  assert.notEqual(o.status, "fulfilled");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  const none = await staffFulfil(t.db, orderId);
  assert.deepEqual([none.ok, none.ok ? null : none.code], [false, "invalid_choice"], "no key exists to select");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  // The administrator stocks a replacement key and retries; the order completes.
  const csv = `product,license_key\n${SLUG},TEST-WIN11-HOME-0009\n`;
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  const items = await t.db.orderItem.findMany({ where: { orderId } });
  const fresh = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  const retry = await shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId, keys: { [items[0].id]: [fresh.id] } } }));
  assert.equal(retry.status, 200, JSON.stringify(await retry.clone().json()));
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).fulfilmentStatus, "fulfilled");
  assert.ok(id);
});

test("an expired reservation is reused by its own order when nobody else took the key", async () => {
  const { publicId } = await makeSellable([KEYS[0], KEYS[1]]);
  const buyer = await customer("late-pay@example.test");
  const orderId = (await json(await placeOrder(buyer, publicId, "order-key-0014"))).order.id as string;
  const { payment } = await startPayment(buyer, orderId, "pay-key-00014");
  // 20 minutes later (past the 15-minute hold) the payment webhook arrives; nobody else took the key.
  const later = new Date(NOW.getTime() + 20 * 60_000);
  const h = buildHandlers(testDeps(t.db, { env: ENABLED_ENV, now: later }));
  assert.equal((await webhook("payment.paid", payment, undefined, h)).status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "paid");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await staffFulfil(t.db, orderId, { now: later })).ok, true);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: orderId } })).status, "fulfilled");
  assert.equal(await t.db.licenceAssignment.count(), 1);
});

// =============================== promotion and own stock ===============================

test("promotion is explicit, in place, permissioned and audited; demotion only while nothing depends on the product", async () => {
  const id = await productId();
  const a = admin();
  const promote = (confirm: string, api = a) => api.productPromotePost(req("POST", `/api/admin/products/${id}/promote`, { body: { confirm } }), ctx({ id }));
  assert.equal((await promote("wrong-slug")).status, 422, "a wrong confirmation is refused");
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id } })).origin, "reference");
  const staff = admin(ENABLED_ENV, { kind: "admin", id: "test-admin", role: "admin" });
  assert.equal((await promote(SLUG, staff)).status, 403, "approval needs catalogue:approve");
  assert.equal((await promote(SLUG)).status, 200);
  assert.equal((await promote(SLUG)).status, 409, "already commercial");
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([v.origin, v.status, v.slug], ["commercial", "draft", SLUG]);

  const demote = (confirm: string) => a.productDemotePost(req("POST", `/api/admin/products/${id}/demote`, { body: { confirm } }), ctx({ id }));
  assert.equal((await demote("nope")).status, 422);
  // Own stock cannot be set up for a reference product, and works once promoted.
  assert.equal((await a.ownStockPost(req("POST", `/api/admin/products/${id}/own-stock`, { body: {} }), ctx({ id }))).status, 400, "the attestation is mandatory");
  assert.equal((await a.ownStockPost(req("POST", `/api/admin/products/${id}/own-stock`, { body: { attestation: true } }), ctx({ id }))).status, 201);
  assert.equal((await a.ownStockPost(req("POST", `/api/admin/products/${id}/own-stock`, { body: { attestation: true } }), ctx({ id }))).status, 201, "repeating it changes nothing");
  assert.equal(await t.db.supplier.count({ where: { type: "internal" } }), 1);
  assert.equal(await t.db.supplierProduct.count({ where: { variantId: id } }), 1);
  // A mapping exists now, so demotion is refused until nothing depends on the product.
  const blocked = await demote(SLUG);
  assert.equal(blocked.status, 409);
  assert.match(JSON.stringify(await json(blocked)), /supplier mapping/);
  await t.db.supplierProduct.deleteMany({ where: { variantId: id } });
  assert.equal((await demote(SLUG)).status, 200);
  const back = await t.db.productVariant.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([back.origin, back.status, back.availability], ["reference", "inactive", "unknown"]);
  const actions = (await t.db.adminAuditLog.findMany({ select: { action: true } })).map((x) => x.action);
  for (const x of ["product.promote", "product.demote", "stock.own"]) assert.ok(actions.includes(x), x);

  // Keys, orders or cart lines block demotion as well.
  await promote(SLUG);
  await a.ownStockPost(req("POST", `/api/admin/products/${id}/own-stock`, { body: { attestation: true } }), ctx({ id }));
  await t.db.productVariant.update({ where: { id }, data: { taxClass: "standard" } });
  const csv = `product,license_key\n${SLUG},TEST-WIN11-HOME-0001\n`;
  assert.equal((await a.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  await t.db.supplierProduct.deleteMany({ where: { variantId: id } }).catch(() => undefined);
  const withKeys = await demote(SLUG);
  assert.equal(withKeys.status, 409);
  assert.match(JSON.stringify(await json(withKeys)), /licence key/);
});

test("importing keys needs a supply source: a commercial product without one is refused with the reason", async () => {
  const id = await productId();
  const a = admin();
  await a.productPromotePost(req("POST", `/api/admin/products/${id}/promote`, { body: { confirm: SLUG } }), ctx({ id }));
  const csv = `product,license_key\n${SLUG},TEST-WIN11-HOME-0001\n`;
  const preview = await json(await a.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "preview", format: "csv", content: csv } })));
  assert.equal(preview.data.counts.invalid, 1);
  assert.match(preview.data.rows[0].reason, /supply source/);
  assert.equal(await t.db.licenceInventory.count(), 0);
});

// =============================== the fake provider itself ===============================

test("the fake provider is refused in production and without a webhook secret; a registered provider always wins", () => {
  assert.equal(resolvePaymentProvider("fake", { env: { NODE_ENV: "production" }, webhookSecret: "s" }).key, "unconfigured");
  assert.equal(resolvePaymentProvider("fake", { env: {}, webhookSecret: null }).key, "unconfigured");
  assert.equal(resolvePaymentProvider("stripe", { env: {}, webhookSecret: "s" }).key, "unconfigured");
  assert.equal(resolvePaymentProvider("fake", { env: {}, webhookSecret: "s" }).key, "fake");
  assert.equal(resolvePaymentProvider(null, { env: {}, webhookSecret: "s" }).key, "unconfigured");
});

test("fake provider: createCheckout is idempotent; refund interface is compatible and deterministic", async () => {
  const input = { orderId: "o1", orderNumber: "LH-1", amountCents: 100, currency: "EUR", idempotencyKey: "same-key-0001", successUrl: "https://x/ok", cancelUrl: "https://x/no" };
  const a = await fake.createCheckout(input);
  const b = await fake.createCheckout(input);
  assert.equal(a.providerPaymentId, b.providerPaymentId);
  assert.notEqual((await fake.createCheckout({ ...input, idempotencyKey: "other-key-0001" })).providerPaymentId, a.providerPaymentId);
  assert.deepEqual(await fake.retrievePayment(a.providerPaymentId), { status: "pending", amountCents: 100, currency: "EUR" });
  const r1 = await fake.refundPayment({ providerPaymentId: a.providerPaymentId, amountCents: 100, idempotencyKey: "refund-key-1" });
  assert.equal(r1.providerRefundId, (await fake.refundPayment({ providerPaymentId: a.providerPaymentId, amountCents: 100, idempotencyKey: "refund-key-1" })).providerRefundId);
});

test("reservation is exclusive: while one order transaction holds the last key, a second cannot take it (SKIP LOCKED), and exactly one order item holds it", async () => {
  const { id } = await makeSellable([KEYS[0]]);
  const { inTransaction } = await import("../db/prisma");
  const { reserveInTransaction } = await import("../repositories/reservations");
  const { LicenceError } = await import("../commerce/licence");
  const buyer = await customer("lock@example.test");
  const orderId = (await json(await placeOrder(buyer, (await t.db.productVariant.findUniqueOrThrow({ where: { id } })).catalogueProductId, "order-key-0015"))).order.id as string;
  // Free the key again so two transactions compete for it from the available pool.
  await t.db.licenceInventory.updateMany({ data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
  const items = [await t.db.orderItem.findFirstOrThrow({ where: { orderId } }), await t.db.orderItem.findFirstOrThrow({ where: { orderId } })];

  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  let firstHasKey!: () => void;
  const ready = new Promise<void>((resolve) => (firstHasKey = resolve));
  const first = inTransaction(t.db, async (tx) => {
    await reserveInTransaction(tx, [{ orderItemId: items[0].id, variantId: id, quantity: 1 }], NOW, 15 * 60_000);
    firstHasKey();
    await hold; // keep the row locked while the second buyer tries
  });
  await ready;
  const second = await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: items[1].id, variantId: id, quantity: 1 }], NOW, 15 * 60_000)).then(
    () => "got the key",
    (e: unknown) => (e instanceof LicenceError ? e.code : "other error"),
  );
  assert.equal(second, "insufficient_stock");
  release();
  await first;
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 1);
});

test("a lapsed hold that was released and sold to someone else is NOT stolen back: the late payer's fulfilment fails safely and the other buyer keeps the key", async () => {
  const { publicId } = await makeSellable([KEYS[0]]);
  const { releaseExpiredReservations } = await import("../repositories/licences");
  const slow = await customer("slow@example.test");
  const quick = await customer("quick@example.test");
  const slowOrder = (await json(await placeOrder(slow, publicId, "order-key-0016"))).order.id as string;
  const { payment } = await startPayment(slow, slowOrder, "pay-key-00016");

  // Starting the payment extended the hold to 30 minutes, so a sweep 20 minutes in must not touch it ...
  assert.equal(await releaseExpiredReservations(t.db, new Date(NOW.getTime() + 20 * 60_000)), 0);
  // ... but 45 minutes pass with no payment; the expiry sweep returns the key to the pool and another customer buys it.
  const later = new Date(NOW.getTime() + 45 * 60_000);
  assert.equal(await releaseExpiredReservations(t.db, later), 1);
  const h = buildHandlers(testDeps(t.db, { env: ENABLED_ENV, now: later }));
  const quickOrder = await placeOrder(quick, publicId, "order-key-0017", h);
  assert.equal(quickOrder.status, 201);
  const quickItem = await t.db.orderItem.findFirstOrThrow({ where: { orderId: (await json(quickOrder)).order.id } });

  // The slow customer's payment finally arrives. They are paid but cannot be given a key that now belongs to someone else.
  const hook = await json(await webhook("payment.paid", payment, undefined, h));
  assert.deepEqual([hook.outcome, hook.fulfilment], ["applied", "awaiting_review"]);
  const slowNow = await t.db.order.findUniqueOrThrow({ where: { id: slowOrder } });
  assert.deepEqual([slowNow.paymentStatus, slowNow.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await staffFulfil(t.db, slowOrder, { now: later })).ok, false, "the key belongs to the other buyer: it cannot be selected");
  const key = await t.db.licenceInventory.findFirstOrThrow();
  assert.deepEqual([key.status, key.reservedForOrderItemId], ["reserved", quickItem.id]);
});
