import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCouponUsable, computeDiscount, normaliseCode, type CouponRule } from "./coupon";
import { createOrder, orderTotalsConsistent, type CreateOrderInput, type Order } from "./order";
import { ADDRESS, cartOf, lookupOf, NOW, sellable, TAX, withPrice } from "./testkit";

const rule = (o: Partial<CouponRule> = {}): CouponRule => ({
  id: "c1", code: "SAVE10", kind: "percent", percentBps: 1000, amountCents: null, currency: null, minSubtotalCents: null, publisherId: null, categoryId: null,
  startsAt: null, endsAt: null, maxRedemptions: null, maxPerCustomer: null, firstOrderOnly: false, active: true, ...o,
});
const usage = (o: Partial<{ total: number; byCustomer: number; customerPaidOrders: number; customerLiveFirstOrderOrders: number }> = {}) => ({ total: 0, byCustomer: 0, customerPaidOrders: 0, customerLiveFirstOrderOrders: 0, ...o });

test("codes are normalised to upper case and anything that cannot be a code is refused before any lookup", () => {
  assert.equal(normaliseCode("  save10 "), "SAVE10");
  assert.equal(normaliseCode("spring-2030_x"), "SPRING-2030_X");
  for (const bad of ["", "ab", "has space", "a".repeat(41), "drop;table", 42, null, undefined]) assert.equal(normaliseCode(bad), null, String(bad));
});

test("usability: active flag, start and end dates, total and per-customer limits, first-order-only", () => {
  assert.equal(checkCouponUsable(rule(), usage(), NOW), null);
  assert.equal(checkCouponUsable(rule({ active: false }), usage(), NOW), "inactive");
  assert.equal(checkCouponUsable(rule({ startsAt: new Date(NOW.getTime() + 1) }), usage(), NOW), "not_started");
  assert.equal(checkCouponUsable(rule({ endsAt: NOW }), usage(), NOW), "expired"); // the end is exclusive
  assert.equal(checkCouponUsable(rule({ endsAt: new Date(NOW.getTime() + 1) }), usage(), NOW), null);
  assert.equal(checkCouponUsable(rule({ maxRedemptions: 5 }), usage({ total: 5 }), NOW), "exhausted");
  assert.equal(checkCouponUsable(rule({ maxRedemptions: 5 }), usage({ total: 4 }), NOW), null);
  assert.equal(checkCouponUsable(rule({ maxPerCustomer: 1 }), usage({ byCustomer: 1 }), NOW), "customer_limit");
  assert.equal(checkCouponUsable(rule({ firstOrderOnly: true }), usage({ customerPaidOrders: 1 }), NOW), "first_order_only");
  assert.equal(checkCouponUsable(rule({ firstOrderOnly: true }), usage(), NOW), null);
});

test("first-order codes: one live order per customer across all of them; paid beats in-use; ordinary codes are not counted", () => {
  const live = usage({ customerLiveFirstOrderOrders: 1 });
  assert.equal(checkCouponUsable(rule({ firstOrderOnly: true }), live, NOW), "first_order_in_use");
  assert.equal(checkCouponUsable(rule({ firstOrderOnly: true }), usage({ customerLiveFirstOrderOrders: 1, customerPaidOrders: 1 }), NOW), "first_order_only");
  assert.equal(checkCouponUsable(rule({ firstOrderOnly: false }), live, NOW), null, "an ordinary code is not blocked by a first-order order");
  assert.equal(checkCouponUsable(rule({ firstOrderOnly: true, maxPerCustomer: 1 }), usage({ byCustomer: 1, customerLiveFirstOrderOrders: 1 }), NOW), "customer_limit", "the per-customer limit is checked first");
});

test("a percentage is shared across eligible lines in proportion, to the cent, and never exceeds a line", () => {
  const d = computeDiscount(rule({ percentBps: 1000 }), [{ key: "a", amountCents: 333, eligible: true }, { key: "b", amountCents: 667, eligible: true }, { key: "c", amountCents: 5000, eligible: false }], "EUR");
  assert.ok(d.ok);
  assert.equal(d.totalCents, 100); // 10% of the eligible 1000, not of the basket
  assert.equal(d.perLine.get("a")! + d.perLine.get("b")!, 100);
  assert.deepEqual([d.perLine.get("a"), d.perLine.get("b"), d.perLine.has("c")], [33, 67, false]);
});

test("a fixed amount needs the basket's currency and is capped so the eligible lines keep at least one cent", () => {
  assert.deepEqual(computeDiscount(rule({ kind: "fixed", percentBps: null, amountCents: 500, currency: "USD" }), [{ key: "a", amountCents: 1000, eligible: true }], "EUR"), { ok: false, reason: "currency" });
  const capped = computeDiscount(rule({ kind: "fixed", percentBps: null, amountCents: 50_000, currency: "EUR" }), [{ key: "a", amountCents: 1000, eligible: true }], "EUR");
  assert.ok(capped.ok);
  assert.equal(capped.totalCents, 999);
});

test("minimum spend is measured on the whole basket; nothing eligible is a refusal, not a zero discount", () => {
  assert.deepEqual(computeDiscount(rule({ minSubtotalCents: 2000 }), [{ key: "a", amountCents: 1999, eligible: true }], "EUR"), { ok: false, reason: "min_subtotal" });
  assert.deepEqual(computeDiscount(rule(), [{ key: "a", amountCents: 1999, eligible: false }], "EUR"), { ok: false, reason: "not_eligible" });
  assert.deepEqual(computeDiscount(rule({ percentBps: 1 }), [{ key: "a", amountCents: 50, eligible: true }], "EUR"), { ok: false, reason: "not_eligible" }); // rounds to 0
});

// ---------- the discount inside an order ----------

const a = sellable({ id: "a", familyId: "fam-a", name: "Product A", price: withPrice(10_000) });
const b = sellable({ id: "b", familyId: "fam-b", name: "Product B", price: withPrice(2_999), taxClass: "zero" });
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

test("a discounted order: tax is charged on the discounted amount and the stored totals stay consistent", () => {
  const o = create({ coupon: { rule: rule({ percentBps: 1000 }), eligible: () => true } });
  // lines 20_000 and 2_999: 10% of 22_999 = 2_299, shared 1_999.22 / 299.78 -> 1_999 / 300 (the remainder cent goes to the larger fraction)
  assert.deepEqual(o.items.map((l) => [l.discountCents, l.taxCents, l.totalCents]), [[1_999, 4_500, 22_501], [300, 0, 2_699]]);
  assert.deepEqual([o.subtotalCents, o.discountCents, o.taxCents, o.totalCents], [22_999, 2_299, 4_500, 25_200]);
  assert.equal(o.couponCode, "SAVE10");
  assert.equal(orderTotalsConsistent(o), true);
  // A tampered line discount breaks the check (payment start refuses such an order).
  assert.equal(orderTotalsConsistent({ ...o, items: [{ ...o.items[0], discountCents: 1_998 }, o.items[1]] }), false);
  assert.equal(orderTotalsConsistent({ ...o, discountCents: 0 }), false);
});

test("a scoped code only discounts its lines; an order without a code is unchanged", () => {
  const o = create({ coupon: { rule: rule({ percentBps: 5000 }), eligible: (v) => v.familyId === "fam-b" } });
  assert.deepEqual(o.items.map((l) => l.discountCents), [0, 1_499]);
  assert.equal(orderTotalsConsistent(o), true);
  const plain = create();
  assert.deepEqual([plain.discountCents, plain.couponCode, plain.totalCents], [0, null, 27_999]);
});

test("a code that cannot apply to the basket refuses the whole order with the reason", () => {
  const r = createOrder(input({ coupon: { rule: rule({ minSubtotalCents: 1_000_000 }), eligible: () => true } }));
  assert.deepEqual(r, { ok: false, error: { code: "coupon_invalid", reason: "min_subtotal" } });
});

test("tax-inclusive prices: the discount comes off the gross price and the tax is extracted from what is left", () => {
  const inc = sellable({ id: "i", price: withPrice(12_500, { taxInclusive: true }) });
  const o = create({ cart: cartOf({ variantId: "i", quantity: 1, unitPriceCents: 12_500 }), lookup: lookupOf(inc), coupon: { rule: rule({ kind: "fixed", percentBps: null, amountCents: 2_500, currency: "EUR" }), eligible: () => true } });
  assert.deepEqual([o.items[0].discountCents, o.items[0].totalCents, o.items[0].taxCents], [2_500, 10_000, 2_000]);
  assert.equal(o.totalCents, 10_000);
  assert.equal(orderTotalsConsistent(o), true);
});
