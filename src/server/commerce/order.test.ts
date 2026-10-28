import assert from "node:assert/strict";
import { test } from "node:test";
import { cartOf, ADDRESS, lookupOf, NOW, sellable, TAX, withPrice } from "./testkit";
import { createOrder, generateOrderNumber, setFulfilmentStatus, setPaymentStatus, transitionOrder, type CreateOrderInput, type Order } from "./order";
import { NO_TAX_RULES } from "./tax";
import { TransitionError } from "./status";

const a = sellable({ id: "a", name: "Product A", price: withPrice(10_000) });
const b = sellable({ id: "b", name: "Product B", sku: "SKU-B", price: withPrice(2_999), taxClass: "zero" });

const input = (o: Partial<CreateOrderInput> = {}): CreateOrderInput => ({
  id: "ord-1", orderNumber: "LH-20300115-TESTTEST", customerId: "cust-1",
  cart: cartOf({ variantId: "a", quantity: 2, unitPriceCents: 10_000 }, { variantId: "b", quantity: 1, unitPriceCents: 2_999 }),
  lookup: lookupOf(a, b), billingAddress: ADDRESS, taxConfig: TAX, commerceEnabled: true, now: NOW, ...o,
});
const create = (o?: Partial<CreateOrderInput>): Order => {
  const r = createOrder(input(o));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  return r.order;
};

test("an order is priced by the server: lines, per-line tax from configured rules, totals that add up", () => {
  const o = create();
  assert.deepEqual(o.items.map((l) => [l.productName, l.quantity, l.unitPriceCents, l.taxRateBps, l.taxCents, l.totalCents]), [
    ["Product A", 2, 10_000, 2500, 5_000, 25_000],
    ["Product B", 1, 2_999, 0, 0, 2_999],
  ]);
  assert.deepEqual([o.subtotalCents, o.discountCents, o.taxCents, o.totalCents], [22_999, 0, 5_000, 27_999]);
  assert.equal(o.totalCents, o.subtotalCents - o.discountCents + o.taxCents);
  assert.deepEqual([o.status, o.paymentStatus, o.fulfilmentStatus, o.currency], ["pending", "unpaid", "unfulfilled", "EUR"]);
  assert.equal(o.taxBasis, "rule:test-xx-standard,rule:test-xx-zero");
  assert.equal(o.events[0].to, "pending");
});

test("the order keeps the product as it was sold: later changes to the product do not change it", () => {
  const live = sellable({ id: "a", name: "Product A", platforms: ["Windows"], price: withPrice(10_000) });
  const order = create({ lookup: lookupOf(live, b) });
  const before = JSON.stringify(order);
  live.name = "Renamed Product";
  live.sku = "NEW-SKU";
  live.price = withPrice(99_999);
  live.platforms.push("macOS");
  live.status = "discontinued";
  assert.equal(JSON.stringify(order), before);
  assert.equal(order.items[0].productName, "Product A");
  assert.equal(order.items[0].sku, "TEST-SKU-1");
  assert.deepEqual(order.items[0].productSnapshot.platforms, ["Windows"]);
  assert.equal(order.items[0].variantLabel, "1 device");
  assert.equal(order.items[0].publisherName, "Test Publisher");
  assert.equal(Object.isFrozen(order.items[0].productSnapshot), true);
});

test("addresses are copied into the order", () => {
  const address = { ...ADDRESS };
  const order = create({ billingAddress: address });
  address.city = "Elsewhere";
  assert.equal(order.billingAddress.city, "Testville");
});

test("an order cannot be created from an empty cart, an unorderable line, a moved price, or without a tax rule", () => {
  assert.deepEqual(createOrder(input({ cart: { id: "c", currency: null, items: [] } })), { ok: false, error: { code: "empty_cart" } });
  assert.deepEqual(createOrder(input({ lookup: lookupOf(a, sellable({ id: "b", availability: "out_of_stock" })) })), { ok: false, error: { code: "not_orderable", variantId: "b", reason: "out_of_stock" } });
  assert.deepEqual(createOrder(input({ lookup: lookupOf(a) })), { ok: false, error: { code: "not_orderable", variantId: "b", reason: "variant_not_found" } });
  assert.deepEqual(createOrder(input({ lookup: lookupOf(sellable({ id: "a", price: withPrice(10_500) }), b) })), { ok: false, error: { code: "price_changed", variantId: "a", snapshotCents: 10_000, currentCents: 10_500 } });
  assert.deepEqual(createOrder(input({ commerceEnabled: false })), { ok: false, error: { code: "not_orderable", variantId: "a", reason: "commerce_disabled" } });
  assert.deepEqual(createOrder(input({ taxConfig: NO_TAX_RULES })), { ok: false, error: { code: "tax_unavailable", variantId: "a", tax: "unconfigured" } });
  assert.deepEqual(createOrder(input({ billingAddress: { ...ADDRESS, countryCode: "ZZ" } })), { ok: false, error: { code: "tax_unavailable", variantId: "a", tax: "no_rule" } });
});

test("tax-inclusive prices are split into net and tax without changing the gross the customer sees", () => {
  const inclusive = sellable({ id: "a", price: withPrice(12_500, { taxInclusive: true }) });
  const order = create({ lookup: lookupOf(inclusive), cart: cartOf({ variantId: "a", quantity: 1, unitPriceCents: 12_500 }) });
  assert.deepEqual([order.subtotalCents, order.taxCents, order.totalCents], [10_000, 2_500, 12_500]);
});

test("status changes follow the machine, are recorded, and respect payment and fulfilment state", () => {
  let o = create();
  o = transitionOrder(o, "payment_pending", { id: "customer:1" }, null, NOW);
  assert.equal(o.placedAt?.getTime(), NOW.getTime());
  assert.throws(() => transitionOrder(o, "paid", { id: "system" }, null, NOW), /requires a paid payment/); // payment must really be paid
  o = transitionOrder(setPaymentStatus(setPaymentStatus(o, "pending"), "paid"), "paid", { id: "webhook" }, "confirmed", NOW);
  o = transitionOrder(o, "processing", { id: "system" }, null, NOW);
  assert.throws(() => transitionOrder(o, "fulfilled", { id: "system" }, null, NOW), /requires fulfilled licences/);
  o = transitionOrder(setFulfilmentStatus(setFulfilmentStatus(o, "processing"), "fulfilled"), "fulfilled", { id: "system" }, null, NOW);
  o = transitionOrder(o, "completed", { id: "system" }, null, NOW);
  assert.deepEqual(o.events.map((e) => e.to), ["pending", "payment_pending", "paid", "processing", "fulfilled", "completed"]);
  assert.throws(() => transitionOrder(o, "pending", { id: "system" }, null, NOW), TransitionError);
});

test("transitionOrder never mutates the order it was given", () => {
  const o = create();
  const next = transitionOrder(o, "cancelled", { id: "customer:1" }, "changed my mind", NOW);
  assert.equal(o.status, "pending");
  assert.equal(o.events.length, 1);
  assert.equal(next.status, "cancelled");
});

test("order numbers are day-stamped, readable, and use a restricted alphabet", () => {
  const n = generateOrderNumber(NOW, () => Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.equal(n, "LH-20300115-ABCDEFGH");
  assert.match(generateOrderNumber(NOW), /^LH-20300115-[A-HJKMNP-Z2-9]{8}$/);
});
