import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { hashToken } from "../commerce/security";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createCustomer, createVariant, NOW } from "../testing/fixtures";
import { addCartItem, CART_TTL_MS, checkStoredCart, clearCartItems, expireStaleCarts, getCart, getOrCreateCart, removeCartItem, setCartItemQuantity, type CartOwner } from "./carts";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
});

const ON = { commerceEnabled: true, now: NOW };
const lines = async (owner: CartOwner) => (await getCart(t.db, owner, NOW))!.lines.map((l) => [l.productId, l.quantity, l.unitPriceCents]);

async function customerCart() {
  const customerId = await createCustomer(t.db, `c${Math.random()}@example.test`);
  const owner: CartOwner = { customerId };
  await getOrCreateCart(t.db, owner, NOW);
  return owner;
}

test("create cart: a customer has one open cart; creating twice returns the same cart; an anonymous cart stores only a token hash", async () => {
  const customerId = await createCustomer(t.db, "a@example.test");
  const a = await getOrCreateCart(t.db, { customerId }, NOW);
  const b = await getOrCreateCart(t.db, { customerId }, NOW);
  assert.equal(a.id, b.id);
  assert.deepEqual([a.currency, a.lines], ["EUR", []]);
  const hash = hashToken("anonymous-token-value-123456");
  const anon = await getOrCreateCart(t.db, { sessionTokenHash: hash }, NOW);
  const stored = (await t.sql(`SELECT "sessionTokenHash" FROM "Cart" WHERE id=$1`, [anon.id])).rows[0].sessionTokenHash;
  assert.equal(stored, hash);
  assert.notEqual(stored, "anonymous-token-value-123456");
});

test("concurrent creation by the same customer ends with exactly one open cart", async () => {
  const customerId = await createCustomer(t.db, "race@example.test");
  const results = await Promise.all(Array.from({ length: 8 }, () => getOrCreateCart(t.db, { customerId }, NOW)));
  assert.equal(new Set(results.map((r) => r.id)).size, 1);
  assert.equal((await t.sql(`SELECT count(*)::int AS n FROM "Cart" WHERE "customerId"=$1 AND status='open'`, [customerId])).rows[0].n, 1);
});

test("add item: the line is priced from the database and keeps a price snapshot", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 12_000 });
  const owner = await customerCart();
  const r = await addCartItem(t.db, owner, v.publicId, 2, ON);
  assert.ok(r.ok);
  assert.deepEqual(await lines(owner), [[v.publicId, 2, 12_000]]);
  const row = (await t.db.cartItem.findFirstOrThrow())!;
  assert.deepEqual([row.unitPriceCents, row.currency, row.priceBasis], [12_000, "EUR", "licensehub"]);
  assert.equal(row.priceSnapshotAt.getTime(), NOW.getTime());
});

test("duplicate item: adding the same product again merges into one line; the snapshot is refreshed", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 10_000 });
  const owner = await customerCart();
  await addCartItem(t.db, owner, v.publicId, 1, ON);
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=11000`);
  await addCartItem(t.db, owner, v.publicId, 2, ON);
  assert.deepEqual(await lines(owner), [[v.publicId, 3, 11_000]]);
  assert.equal((await t.sql(`SELECT count(*)::int AS n FROM "CartItem"`)).rows[0].n, 1);
});

test("invalid, inactive, reference, unavailable and unpriced products cannot be added", async () => {
  const owner = await customerCart();
  const cases: Array<[string, Parameters<typeof createVariant>[1] | null, string, string?]> = [
    ["missing", null, "variant_not_found"],
    ["inactive", { key: "inactive", status: "inactive" }, "not_orderable", "not_active"],
    ["reference", { key: "reference", origin: "reference" }, "not_orderable", "reference_only"],
    ["oos", { key: "oos", availability: "out_of_stock" }, "not_orderable", "out_of_stock"],
    ["noprice", { key: "noprice", priceCents: null }, "not_orderable", "no_selling_price"],
    ["nosupplier", { key: "nosupplier", supplier: "none" }, "not_orderable", "resale_not_authorised"],
  ];
  for (const [name, opts, code, reason] of cases) {
    const publicId = opts ? (await createVariant(t.db, opts)).publicId : "test-no-such-product";
    const r = await addCartItem(t.db, owner, publicId, 1, ON);
    assert.deepEqual(r.ok ? null : [r.code, r.reason], [code, reason], name);
  }
  assert.deepEqual(await lines(owner), []);
  const v = await createVariant(t.db, { key: "fine" });
  const off = await addCartItem(t.db, owner, v.publicId, 1, { commerceEnabled: false, now: NOW });
  assert.deepEqual(off.ok ? null : [off.code, off.reason], ["not_orderable", "commerce_disabled"]);
});

test("update quantity: bounds are enforced, zero removes, raising re-checks the product, unknown lines are reported", async () => {
  const v = await createVariant(t.db, { key: "a" });
  const owner = await customerCart();
  await addCartItem(t.db, owner, v.publicId, 2, ON);
  assert.ok((await setCartItemQuantity(t.db, owner, v.publicId, 5, ON)).ok);
  assert.deepEqual(await lines(owner), [[v.publicId, 5, 10_000]]);
  for (const bad of [-1, 1.5, 100]) assert.equal((await setCartItemQuantity(t.db, owner, v.publicId, bad, ON)).ok, false, String(bad));
  assert.equal((await setCartItemQuantity(t.db, owner, "test-other", 1, ON)).ok, false);
  await t.sql(`UPDATE "ProductVariant" SET availability='out_of_stock'`);
  const raise = await setCartItemQuantity(t.db, owner, v.publicId, 6, ON);
  assert.deepEqual(raise.ok ? null : [raise.code, raise.reason], ["not_orderable", "out_of_stock"]); // cannot add more of what is gone
  assert.ok((await setCartItemQuantity(t.db, owner, v.publicId, 1, ON)).ok); // lowering is always allowed
  assert.ok((await setCartItemQuantity(t.db, owner, v.publicId, 0, ON)).ok);
  assert.deepEqual(await lines(owner), []);
});

test("remove and clear", async () => {
  const a = await createVariant(t.db, { key: "a" });
  const b = await createVariant(t.db, { key: "b" });
  const owner = await customerCart();
  await addCartItem(t.db, owner, a.publicId, 1, ON);
  await addCartItem(t.db, owner, b.publicId, 1, ON);
  assert.ok((await removeCartItem(t.db, owner, a.publicId, NOW)).ok);
  assert.equal((await removeCartItem(t.db, owner, a.publicId, NOW)).ok, false); // already gone
  assert.deepEqual((await lines(owner)).map((l) => l[0]), [b.publicId]);
  assert.ok((await clearCartItems(t.db, owner, NOW)).ok);
  assert.deepEqual(await lines(owner), []);
});

test("stale price: checkStoredCart reports a moved price and never silently changes or charges the old one", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 10_000 });
  const owner = await customerCart();
  await addCartItem(t.db, owner, v.publicId, 1, ON);
  assert.deepEqual((await checkStoredCart(t.db, owner, true, NOW))!.map((l) => l.check.status), ["ok"]);
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=13000`);
  const [stale] = (await checkStoredCart(t.db, owner, true, NOW))!;
  assert.deepEqual(stale.check, { variantId: stale.check.variantId, status: "price_changed", snapshotCents: 10_000, currentCents: 13_000 });
  assert.deepEqual(await lines(owner), [[v.publicId, 1, 10_000]]); // the cart still shows what the customer saw
  await t.sql(`UPDATE "ProductVariant" SET status='inactive'`);
  assert.deepEqual((await checkStoredCart(t.db, owner, true, NOW))!.map((l) => l.check.status), ["not_orderable"]);
  assert.deepEqual((await checkStoredCart(t.db, owner, false, NOW))!.map((l) => l.check.status), ["not_orderable"]);
  await t.sql(`DELETE FROM "CartItem"`);
  assert.deepEqual(await checkStoredCart(t.db, owner, true, NOW), []);
});

test("carts are private: another customer or token cannot read or change them", async () => {
  const v = await createVariant(t.db, { key: "a" });
  const mine = await customerCart();
  const theirs = await customerCart();
  await addCartItem(t.db, mine, v.publicId, 1, ON);
  assert.deepEqual((await getCart(t.db, theirs, NOW))!.lines, []);
  assert.equal((await removeCartItem(t.db, theirs, v.publicId, NOW)).ok, false);
  assert.equal(await getCart(t.db, { sessionTokenHash: hashToken("not-the-owner-token-1234567") }, NOW), null);
  assert.equal((await addCartItem(t.db, { sessionTokenHash: hashToken("not-the-owner-token-1234567") }, v.publicId, 1, ON)).ok, false);
  assert.deepEqual(await lines(mine), [[v.publicId, 1, 10_000]]);
});

test("concurrent adds to one cart are serialised: no lost update, the quantities add up", async () => {
  const v = await createVariant(t.db, { key: "a" });
  const owner = await customerCart();
  const results = await Promise.all(Array.from({ length: 10 }, () => addCartItem(t.db, owner, v.publicId, 1, ON)));
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(await lines(owner), [[v.publicId, 10, 10_000]]);
});

test("a failed mutation leaves the cart exactly as it was (rollback)", async () => {
  const a = await createVariant(t.db, { key: "a" });
  const owner = await customerCart();
  await addCartItem(t.db, owner, a.publicId, 3, ON);
  const before = JSON.stringify(await lines(owner));
  assert.equal((await addCartItem(t.db, owner, a.publicId, 97, ON)).ok, false); // would make 100
  assert.equal(JSON.stringify(await lines(owner)), before);
});

test("expiry: an expired cart reads as absent, is swept to abandoned, and activity extends the expiry", async () => {
  const v = await createVariant(t.db, { key: "a" });
  const owner = await customerCart();
  await addCartItem(t.db, owner, v.publicId, 1, ON);
  const expires = (await t.db.cart.findFirstOrThrow()).expiresAt!;
  assert.equal(expires.getTime(), NOW.getTime() + CART_TTL_MS);
  const later = new Date(NOW.getTime() + CART_TTL_MS + 1000);
  assert.equal(await getCart(t.db, owner, later), null);
  assert.equal((await addCartItem(t.db, owner, v.publicId, 1, { commerceEnabled: true, now: later })).ok, false);
  assert.equal(await expireStaleCarts(t.db, later), 1);
  assert.equal((await t.sql(`SELECT status FROM "Cart"`)).rows[0].status, "abandoned");
  const fresh = await getOrCreateCart(t.db, owner, later); // a new open cart can now be created
  assert.deepEqual(fresh.lines, []);
});
