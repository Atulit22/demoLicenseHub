import assert from "node:assert/strict";
import { test } from "node:test";
import { canPurchase, AVAILABILITY_TEXT } from "../format";
import { priceBasket, priceServerCart } from "./pricing";
import { addItem, clearBasket, EMPTY_BASKET, getItemCount, getItemQuantity, MAX_QUANTITY, removeItem, updateQuantity } from "./store";

const CATALOGUE = new Map([
  ["w11", { id: "w11", priceCents: 4_800 }],
  ["sql", { id: "sql", priceCents: 21_900 }],
]);

test("add to cart: a new line, then more of the same line; nonsense changes nothing", () => {
  let b = addItem(EMPTY_BASKET, "w11");
  assert.deepEqual(b.items, [{ productId: "w11", quantity: 1 }]);
  b = addItem(b, "w11", 2);
  assert.equal(getItemQuantity(b, "w11"), 3);
  b = addItem(b, "sql");
  assert.equal(getItemCount(b), 4);
  assert.equal(addItem(b, "", 1), b);
  assert.equal(addItem(b, "w11", 0), b);
  assert.equal(addItem(b, "w11", NaN), b);
});

test("a line is capped at the maximum quantity", () => {
  const b = addItem(addItem(EMPTY_BASKET, "w11", MAX_QUANTITY), "w11", 5);
  assert.equal(getItemQuantity(b, "w11"), MAX_QUANTITY);
});

test("quantity change: sets an exact number; below one removes the line; a non-number changes nothing", () => {
  let b = addItem(EMPTY_BASKET, "w11", 2);
  b = updateQuantity(b, "w11", 5);
  assert.equal(getItemQuantity(b, "w11"), 5);
  assert.equal(updateQuantity(b, "w11", "7" as unknown as number), b);
  assert.equal(updateQuantity(b, "w11", 5), b, "same quantity: same state");
  assert.equal(getItemQuantity(updateQuantity(b, "w11", 0), "w11"), 0);
  assert.equal(updateQuantity(b, "unknown", 3), b, "a product not in the basket is not created by an update");
});

test("remove from cart: the line goes, the others stay; removing something absent is a no-op", () => {
  const b = addItem(addItem(EMPTY_BASKET, "w11", 2), "sql");
  const after = removeItem(b, "w11");
  assert.deepEqual(after.items, [{ productId: "sql", quantity: 1 }]);
  assert.equal(removeItem(after, "w11"), after);
  assert.equal(clearBasket(after), EMPTY_BASKET);
});

test("subtotal is the sum of price x quantity, shown excluding tax; lines the catalogue no longer holds are skipped", () => {
  let b = addItem(addItem(EMPTY_BASKET, "w11", 2), "sql");
  b = addItem(b, "gone");
  const t = priceBasket(b, CATALOGUE);
  assert.equal(t.subtotalCents, 2 * 4_800 + 21_900);
  assert.equal(t.itemCount, 3);
  assert.deepEqual(t.lines.map((l) => [l.product.id, l.quantity, l.lineTotalCents]), [["w11", 2, 9_600], ["sql", 1, 21_900]]);
  b = updateQuantity(b, "w11", 5);
  assert.equal(priceBasket(b, CATALOGUE).subtotalCents, 5 * 4_800 + 21_900);
});

test("a server cart shows the server's price for the line, never the catalogue's", () => {
  const t = priceServerCart([{ productId: "w11", quantity: 3, unitPriceCents: 4_500 }], CATALOGUE);
  assert.equal(t.subtotalCents, 13_500);
  assert.equal(t.lines[0].product.priceCents, 4_500);
});

test("Buy now relies on the same rule as Add to basket: only an in-stock or low-stock product can be bought", () => {
  assert.equal(canPurchase("in-stock"), true);
  assert.equal(canPurchase("low-stock"), true);
  for (const s of ["out-of-stock", "unavailable", "unknown"] as const) assert.equal(canPurchase(s), false, s);
  assert.equal(AVAILABILITY_TEXT["out-of-stock"], "Out of stock");
});
