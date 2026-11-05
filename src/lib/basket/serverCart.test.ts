import assert from "node:assert/strict";
import { test } from "node:test";
import { priceServerCart } from "./pricing";
import { cartErrorText, parseCart } from "./serverCart";

test("parseCart accepts the server's cart and ignores anything malformed instead of throwing", () => {
  const cart = parseCart({ id: "c1", currency: "EUR", lines: [{ productId: "p1", quantity: 2, unitPriceCents: 4900, currency: "EUR", priceSnapshotAt: "2030-01-01T00:00:00Z" }, { productId: 5 }, null, { productId: "p2", quantity: 1.5, unitPriceCents: 100 }] });
  assert.deepEqual(cart, { id: "c1", currency: "EUR", lines: [{ productId: "p1", quantity: 2, unitPriceCents: 4900, currency: "EUR" }] });
  for (const bad of [null, undefined, 5, "x", {}, { id: "c", currency: "EUR" }, { id: 1, currency: "EUR", lines: [] }]) assert.equal(parseCart(bad), null);
});

test("a server cart is priced at the SERVER's unit price, whatever the catalogue lookup says", () => {
  const catalogue = new Map([["p1", { id: "p1", priceCents: 1 /* stale browser price */, name: "One" }], ["p2", { id: "p2", priceCents: 700, name: "Two" }]]);
  const priced = priceServerCart([{ productId: "p1", quantity: 3, unitPriceCents: 4900 }, { productId: "gone", quantity: 1, unitPriceCents: 100 }, { productId: "p2", quantity: 1, unitPriceCents: 800 }], catalogue);
  assert.deepEqual(priced.lines.map((l) => [l.product.id, l.product.priceCents, l.quantity, l.lineTotalCents]), [["p1", 4900, 3, 14700], ["p2", 800, 1, 800]]);
  assert.equal(priced.subtotalCents, 15500);
  assert.equal(priced.itemCount, 4);
  assert.equal(catalogue.get("p1")!.priceCents, 1, "the catalogue entry is not mutated");
});

test("cart error codes become plain language and never leak codes or internals", () => {
  for (const code of ["not_orderable", "variant_not_found", "commerce_disabled", "invalid_quantity", "currency_mismatch", "network_error", "rate_limited", "something_else"]) {
    const text = cartErrorText(code, 422);
    assert.ok(text.length > 10 && !text.includes("_"), `${code} -> ${text}`);
  }
  assert.match(cartErrorText("x", 500), /our side/);
});
