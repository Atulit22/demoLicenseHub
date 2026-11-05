import assert from "node:assert/strict";
import { test } from "node:test";
import { addItem, cartSubtotal, checkCart, emptyCart, refreshPrices, removeItem, setQuantity } from "./cart";
import { NOW, sellable, withPrice } from "./testkit";

const v1 = sellable();
const add = (cart = emptyCart("c"), variant = v1, qty = 1, enabled = true) => addItem(cart, variant, qty, enabled, NOW);

test("adding a variant creates a line priced by the server, with a price snapshot", () => {
  const r = add();
  assert.ok(r.ok);
  assert.deepEqual(r.cart.items, [{ variantId: "var-1", quantity: 1, unitPriceCents: 10_000, currency: "EUR", priceBasis: "licensehub", priceSnapshotAt: NOW }]);
  assert.equal(r.cart.currency, "EUR");
  assert.equal(cartSubtotal(r.cart), 10_000);
});

test("addItem has no price parameter: the price can only come from the server's variant record", () => {
  assert.equal(addItem.length, 5); // (cart, variant, quantity, commerceEnabled, now)
});

test("quantities add up, are bounded, and re-adding refreshes the line's snapshot", () => {
  const first = add(emptyCart("c"), v1, 2);
  assert.ok(first.ok);
  const repriced = sellable({ price: withPrice(12_000) });
  const second = addItem(first.cart, repriced, 3, true, new Date(NOW.getTime() + 1000));
  assert.ok(second.ok);
  assert.equal(second.cart.items.length, 1);
  assert.deepEqual([second.cart.items[0].quantity, second.cart.items[0].unitPriceCents], [5, 12_000]);
  for (const bad of [0, -1, 1.5, 100, Number.NaN]) assert.deepEqual(add(emptyCart("c"), v1, bad), { ok: false, code: "invalid_quantity", reason: undefined });
  const full = add(emptyCart("c"), v1, 99);
  assert.ok(full.ok);
  assert.equal(addItem(full.cart, v1, 1, true, NOW).ok, false); // 100 on one line
});

test("unavailable, inactive, reference and unknown variants cannot be added", () => {
  for (const [variant, reason] of [
    [sellable({ availability: "out_of_stock" }), "out_of_stock"],
    [sellable({ status: "inactive" }), "not_active"],
    [sellable({ origin: "reference" }), "reference_only"],
    [sellable({ price: null }), "no_selling_price"],
  ] as const) {
    assert.deepEqual(add(emptyCart("c"), variant), { ok: false, code: "not_orderable", reason });
  }
  assert.deepEqual(addItem(emptyCart("c"), null, 1, true, NOW), { ok: false, code: "variant_not_found", reason: undefined });
  assert.deepEqual(add(emptyCart("c"), v1, 1, false), { ok: false, code: "not_orderable", reason: "commerce_disabled" });
});

test("a cart holds one currency", () => {
  const first = add();
  assert.ok(first.ok);
  const usd = sellable({ id: "var-2", price: withPrice(10_000, { currency: "USD" }) });
  assert.deepEqual(addItem(first.cart, usd, 1, true, NOW), { ok: false, code: "currency_mismatch", reason: undefined });
});

test("set quantity and remove; removing the last line frees the currency", () => {
  const r = add(emptyCart("c"), v1, 2);
  assert.ok(r.ok);
  const set = setQuantity(r.cart, "var-1", 5);
  assert.ok(set.ok && set.cart.items[0].quantity === 5);
  const zeroed = setQuantity(r.cart, "var-1", 0); // zero removes the line
  assert.ok(zeroed.ok && zeroed.cart.items.length === 0);
  assert.equal(setQuantity(r.cart, "nope", 1).ok, false);
  assert.equal(setQuantity(r.cart, "var-1", 100).ok, false);
  const gone = removeItem(r.cart, "var-1");
  assert.ok(gone.ok && gone.cart.currency === null);
  assert.equal(removeItem(r.cart, "nope").ok, false);
});

test("checkCart compares each snapshot with today's server price and availability, and changes nothing", () => {
  const r = add(emptyCart("c"), v1, 1);
  assert.ok(r.ok);
  const live = (v: ReturnType<typeof sellable> | null) => () => v;
  assert.deepEqual(checkCart(r.cart, live(v1), true), [{ variantId: "var-1", status: "ok" }]);
  assert.deepEqual(checkCart(r.cart, live(sellable({ price: withPrice(11_000) })), true), [{ variantId: "var-1", status: "price_changed", snapshotCents: 10_000, currentCents: 11_000 }]);
  assert.deepEqual(checkCart(r.cart, live(sellable({ availability: "out_of_stock" })), true), [{ variantId: "var-1", status: "not_orderable", reason: "out_of_stock" }]);
  assert.deepEqual(checkCart(r.cart, live(null), true), [{ variantId: "var-1", status: "not_orderable", reason: "variant_not_found" }]);
  assert.equal(r.cart.items[0].unitPriceCents, 10_000); // the snapshot itself is untouched
});

test("refreshPrices takes the server's current price for orderable lines, leaves the rest alone, and never takes a price from the caller", () => {
  const later = new Date(NOW.getTime() + 60_000);
  const r = add(emptyCart("c"), v1, 2);
  assert.ok(r.ok);
  const moved = refreshPrices(r.cart, () => sellable({ price: withPrice(11_000) }), true, later);
  assert.deepEqual(moved.items, [{ variantId: "var-1", quantity: 2, unitPriceCents: 11_000, currency: "EUR", priceBasis: "licensehub", priceSnapshotAt: later }]);
  assert.deepEqual(checkCart(moved, () => sellable({ price: withPrice(11_000) }), true), [{ variantId: "var-1", status: "ok" }], "after accepting, checkout would agree");
  // unchanged price: same snapshot object contents, same time (nothing was re-taken)
  assert.deepEqual(refreshPrices(r.cart, () => v1, true, later).items, r.cart.items);
  // a line that can no longer be ordered, or is gone, is left exactly as it was (checkout reports it)
  assert.deepEqual(refreshPrices(r.cart, () => sellable({ availability: "out_of_stock", price: withPrice(5_000) }), true, later).items, r.cart.items);
  assert.deepEqual(refreshPrices(r.cart, () => null, true, later).items, r.cart.items);
  assert.equal(r.cart.items[0].unitPriceCents, 10_000, "the original cart is not mutated");
});
