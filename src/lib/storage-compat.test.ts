// The basket, wishlist and compare stores keep one id string per item in the browser. These tests pin
// that contract: data saved before ids existed (it held slugs) still works, because every sample
// product's id equals its slug, and the new availability model drives what can be bought.

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSampleCatalogue } from "@/data/sample-adapter";
import { priceBasket } from "@/lib/basket/pricing";
import { addItem, getItemCount, MAX_QUANTITY, parseBasket, pruneUnknown as pruneBasket, serializeBasket, updateQuantity } from "@/lib/basket/store";
import { createInMemoryRepository } from "@/lib/catalogue/repository";
import { addToCompare, MAX_COMPARE, parseCompare, pruneUnknown as pruneCompare } from "@/lib/compare/store";
import { toBasketProduct } from "@/lib/format";
import { addToWishlist, parseWishlist, pruneUnknown as pruneWishlist, toggleWishlist } from "@/lib/wishlist/store";
import type { BasketProduct } from "@/types/catalogue";

const repo = createInMemoryRepository(loadSampleCatalogue());
const basketProducts = async (ids: string[]) => new Map<string, BasketProduct>((await repo.getProductsByIds(ids)).map((p) => [p.id, toBasketProduct(p)]));

test("a basket saved with slugs (before ids existed) still loads and totals correctly", async () => {
  const legacy = JSON.stringify({ items: [{ productId: "demosoft-office-suite", quantity: 2 }, { productId: "demosoft-office-cloud-family", quantity: 1 }] });
  const state = parseBasket(legacy);
  assert.equal(getItemCount(state), 3);
  const priced = priceBasket(state, await basketProducts(state.items.map((i) => i.productId)));
  assert.equal(priced.subtotalCents, 2 * 12900 + 5900); // unchanged sample prices
  assert.equal("vatCents" in priced, false); // the browser basket never computes tax
  assert.equal(serializeBasket(state), JSON.stringify({ items: state.items })); // same storage shape as before
});

test("basket operations still work on product ids", () => {
  let s = addItem(parseBasket(null), "demosoft-pdf-pro");
  s = addItem(s, "demosoft-pdf-pro", 2);
  assert.equal(getItemCount(s), 3);
  assert.equal(updateQuantity(s, "demosoft-pdf-pro", 0).items.length, 0);
  assert.equal(updateQuantity(s, "demosoft-pdf-pro", 1000).items[0].quantity, MAX_QUANTITY);
});

test("the server's answer decides which saved items survive; unknown ids are pruned", async () => {
  const state = parseBasket(JSON.stringify({ items: [{ productId: "demosoft-pdf-pro", quantity: 1 }, { productId: "withdrawn-product", quantity: 4 }] }));
  const known = await basketProducts(state.items.map((i) => i.productId));
  const pruned = pruneBasket(state, new Set(known.keys()));
  assert.deepEqual(pruned.items.map((i) => i.productId), ["demosoft-pdf-pro"]);
  // priceBasket also skips lines the lookup did not return, so totals can never include them
  assert.equal(priceBasket(state, known).itemCount, 1);
});

test("what can be added to the basket follows the availability model", async () => {
  const everything = await repo.getProductsByIds(loadSampleCatalogue().products.map((p) => p.id));
  const byId = new Map(everything.map((p) => [p.id, toBasketProduct(p)]));
  assert.equal(byId.get("demovault-password-manager")!.purchasable, false); // out of stock
  assert.equal(byId.get("demosoft-pdf-pro")!.purchasable, true); // low stock can still be bought
  assert.equal(byId.get("demosoft-office-suite")!.purchasable, true);
  assert.equal(everything.filter((p) => !toBasketProduct(p).purchasable).length, 1);
});

test("a wishlist saved with slugs loads, toggles and prunes", async () => {
  const state = parseWishlist(JSON.stringify(["democloud-backup", "democloud-backup", 42, "demopixel-photo-studio"]));
  assert.deepEqual(state, ["democloud-backup", "demopixel-photo-studio"]);
  assert.deepEqual(toggleWishlist(state, "democloud-backup"), ["demopixel-photo-studio"]);
  assert.deepEqual(addToWishlist(state, "demopixel-photo-studio"), state);
  const known = new Set((await repo.getProductsByIds([...state, "gone"])).map((p) => p.id));
  assert.deepEqual(pruneWishlist([...state, "gone"], known), state);
});

test("compare keeps its limit of three and its order, and prunes unknown ids", async () => {
  let s = parseCompare(JSON.stringify(["demosoft-pdf-pro", "democloud-backup", "demoworks-accounting", "demopixel-photo-studio"]));
  assert.equal(s.length, MAX_COMPARE); // a fourth saved entry is dropped on load
  assert.deepEqual(s, ["demosoft-pdf-pro", "democloud-backup", "demoworks-accounting"]);
  assert.equal(addToCompare(s, "demopixel-photo-studio"), s); // full: unchanged
  s = ["demosoft-pdf-pro", "gone"];
  const known = new Set((await repo.getProductsByIds(s)).map((p) => p.id));
  assert.deepEqual(pruneCompare(s, known), ["demosoft-pdf-pro"]);
});

test("every sample id is a valid stored id, so the lookup endpoint accepts it", () => {
  const stored = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
  assert.ok(loadSampleCatalogue().products.every((p) => stored.test(p.id)));
  assert.ok(stored.test("prd_0123456789ab")); // the importer's id format
});
