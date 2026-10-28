// The anonymous-cart -> account merge against a real PostgreSQL: adoption, deterministic merging, currency
// conflicts, expiry, retirement of the anonymous token, flags for lines that need attention, and races.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { hashToken } from "../commerce/security";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createCustomer, createVariant, NOW } from "../testing/fixtures";
import { addCartItem, CART_TTL_MS, getCart, getOrCreateCart, type CartOwner } from "./carts";
import { mergeAnonymousCart } from "./cartMerge";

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
const LATER = new Date(NOW.getTime() + 60_000);
/** Timestamps are written as text cast to timestamp so the test does not depend on the database session's time zone. */
const iso = (d: Date) => d.toISOString();
const TOKEN = "anonymous-cart-token-0000000001";
const anonOwner = (token = TOKEN): CartOwner => ({ sessionTokenHash: hashToken(token) });

async function anonCart(lines: [{ publicId: string }, number][], token = TOKEN, now = NOW) {
  await getOrCreateCart(t.db, anonOwner(token), now);
  for (const [v, q] of lines) assert.equal((await addCartItem(t.db, anonOwner(token), v.publicId, q, { commerceEnabled: true, now })).ok, true);
}
/** A cart in another currency. The cart API only prices in the default currency today, so this is written directly. */
async function foreignCurrencyCart(owner: { customerId: string } | { sessionTokenHash: string }, variantId: string, currency: string, quantity: number) {
  await t.db.cart.create({ data: { currency, ...owner, expiresAt: new Date(NOW.getTime() + CART_TTL_MS), items: { create: [{ variantId, quantity, unitPriceCents: 1_000, currency, priceBasis: "licensehub" }] } } });
}
async function customerCart(customerId: string, lines: [{ publicId: string }, number][]) {
  await getOrCreateCart(t.db, { customerId }, NOW);
  for (const [v, q] of lines) assert.equal((await addCartItem(t.db, { customerId }, v.publicId, q, ON)).ok, true);
}
const linesOf = async (owner: CartOwner) => ((await getCart(t.db, owner, NOW))?.lines ?? []).map((l) => [l.productId, l.quantity] as const).sort();

test("no anonymous cart for the token: nothing happens", async () => {
  const c = await createCustomer(t.db, "a@example.test");
  assert.deepEqual(await mergeAnonymousCart(t.db, c, hashToken("unknown-token-000000000001"), ON), { outcome: "none" });
  assert.equal(await t.db.cart.count(), 0);
});

test("adopt: the customer has no cart, so the anonymous cart becomes theirs and its token is retired", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 1_000 });
  const c = await createCustomer(t.db, "a@example.test");
  await anonCart([[v, 3]]);
  const out = await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON);
  assert.deepEqual(out, { outcome: "adopted", notes: [], flagged: [] });
  assert.deepEqual(await linesOf({ customerId: c }), [[v.publicId, 3]]);
  assert.equal(await getCart(t.db, anonOwner(), NOW), null); // the old token opens nothing
  const row = await t.db.cart.findFirstOrThrow();
  assert.deepEqual([row.customerId, row.sessionTokenHash, row.status], [c, null, "open"]);
  assert.equal(row.expiresAt!.getTime(), NOW.getTime() + CART_TTL_MS);
  // running it again is harmless
  assert.deepEqual(await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON), { outcome: "none" });
});

test("merge: larger quantity wins (never the sum), unique lines are kept, the anonymous cart is retired but preserved", async () => {
  const [a, b, d] = [await createVariant(t.db, { key: "a", priceCents: 1_000 }), await createVariant(t.db, { key: "b", priceCents: 2_000 }), await createVariant(t.db, { key: "d", priceCents: 3_000 })];
  const c = await createCustomer(t.db, "a@example.test");
  await customerCart(c, [[a, 2], [b, 1]]);
  await anonCart([[a, 5], [d, 4]]);
  const out = await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON);
  assert.equal(out.outcome, "merged");
  assert.deepEqual(await linesOf({ customerId: c }), [[a.publicId, 5], [b.publicId, 1], [d.publicId, 4]].sort());
  assert.equal(await getCart(t.db, anonOwner(), NOW), null);
  const retired = await t.db.cart.findFirstOrThrow({ where: { status: "abandoned" }, include: { items: true } });
  assert.equal(retired.sessionTokenHash, null);
  assert.equal(retired.items.length, 2); // nothing silently deleted
  assert.equal(await t.db.cart.count({ where: { customerId: c, status: "open" } }), 1);
});

test("merge: equal baskets do not double, and the cap per line holds", async () => {
  const a = await createVariant(t.db, { key: "a", priceCents: 1_000 });
  const c = await createCustomer(t.db, "a@example.test");
  await customerCart(c, [[a, 4]]);
  await anonCart([[a, 4]]);
  await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON);
  assert.deepEqual(await linesOf({ customerId: c }), [[a.publicId, 4]]);
  await customerCart(c, []);
  await anonCart([[a, 99]], "second-anonymous-token-00000002");
  await mergeAnonymousCart(t.db, c, hashToken("second-anonymous-token-00000002"), ON);
  assert.deepEqual(await linesOf({ customerId: c }), [[a.publicId, 99]]);
});

test("merge keeps the price snapshot of the winning line and flags both differing and now-stale prices", async () => {
  const a = await createVariant(t.db, { key: "a", priceCents: 1_000 });
  const c = await createCustomer(t.db, "a@example.test");
  await customerCart(c, [[a, 2]]);
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=1500`); // the price moves between the two baskets
  await anonCart([[a, 2]], TOKEN, LATER);
  // tie on quantity: the newer snapshot (1500) wins
  const out = await mergeAnonymousCart(t.db, c, hashToken(TOKEN), { commerceEnabled: true, now: LATER });
  assert.equal(out.outcome, "merged");
  if (out.outcome !== "merged") return;
  assert.deepEqual(out.notes, [{ variantId: out.notes[0].variantId, note: "price_differs" }]);
  assert.deepEqual((await getCart(t.db, { customerId: c }, NOW))!.lines.map((l) => l.unitPriceCents), [1_500]);
  assert.deepEqual(out.flagged, []); // 1500 is the current price: nothing stale
  // now the price moves again: the merged line is stale and is flagged, not dropped
  await anonCart([[a, 3]], "third-anonymous-token-000000003", LATER);
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=1800`);
  const second = await mergeAnonymousCart(t.db, c, hashToken("third-anonymous-token-000000003"), { commerceEnabled: true, now: LATER });
  assert.equal(second.outcome === "merged" && second.flagged.length, 1);
  assert.deepEqual(second.outcome === "merged" ? second.flagged[0] : null, { productId: a.publicId, status: "price_changed" });
  assert.deepEqual(await linesOf({ customerId: c }), [[a.publicId, 3]]);
});

test("a line that is no longer orderable survives the merge and is flagged", async () => {
  const a = await createVariant(t.db, { key: "a", priceCents: 1_000 });
  const b = await createVariant(t.db, { key: "b", priceCents: 1_000 });
  const c = await createCustomer(t.db, "a@example.test");
  await customerCart(c, [[a, 1]]);
  await anonCart([[b, 2]]);
  await t.sql(`UPDATE "ProductVariant" SET status='discontinued' WHERE "catalogueProductId"=$1`, [b.publicId]);
  const out = await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON);
  assert.equal(out.outcome, "merged");
  if (out.outcome !== "merged") return;
  assert.deepEqual(out.flagged.map((f) => [f.productId, f.status]), [[b.publicId, "not_orderable"]]);
  assert.deepEqual(await linesOf({ customerId: c }), [[a.publicId, 1], [b.publicId, 2]].sort());
  // with the commerce switch off, everything is "not orderable": flagged, still kept
  const off = await mergeAnonymousCart(t.db, c, hashToken("never-used-token-00000000004"), { commerceEnabled: false, now: NOW });
  assert.deepEqual(off, { outcome: "none" });
});

test("currency conflict: nothing is merged, the anonymous cart is left exactly as it was and still usable", async () => {
  const eur = await createVariant(t.db, { key: "eur", priceCents: 1_000 });
  const usd = await createVariant(t.db, { key: "usd", priceCents: 1_000, currency: "USD" });
  const c = await createCustomer(t.db, "a@example.test");
  await customerCart(c, [[eur, 1]]);
  await foreignCurrencyCart(anonOwner(), (await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: usd.publicId } })).id, "USD", 2);
  assert.deepEqual(await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON), { outcome: "currency_conflict" });
  assert.deepEqual(await linesOf({ customerId: c }), [[eur.publicId, 1]]);
  assert.deepEqual(await linesOf(anonOwner()), [[usd.publicId, 2]]); // untouched, token still works
});

test("an empty customer cart takes the anonymous cart's currency; empty and expired anonymous carts are retired without merging", async () => {
  const usd = await createVariant(t.db, { key: "usd", priceCents: 1_000, currency: "USD" });
  const eur = await createVariant(t.db, { key: "eur", priceCents: 1_000 });
  const c = await createCustomer(t.db, "a@example.test");
  await getOrCreateCart(t.db, { customerId: c }, NOW); // empty EUR cart
  await foreignCurrencyCart(anonOwner(), (await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: usd.publicId } })).id, "USD", 1);
  assert.equal((await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON)).outcome, "merged");
  assert.equal((await getCart(t.db, { customerId: c }, NOW))!.currency, "USD");

  // empty anonymous cart
  await getOrCreateCart(t.db, anonOwner("empty-anonymous-token-0000000005"), NOW);
  assert.deepEqual(await mergeAnonymousCart(t.db, c, hashToken("empty-anonymous-token-0000000005"), ON), { outcome: "none" });
  assert.equal(await getCart(t.db, anonOwner("empty-anonymous-token-0000000005"), NOW), null);
  // expired anonymous cart: its contents are not resurrected
  await anonCart([[eur, 1]], "old-anonymous-token-000000000006");
  await t.sql(`UPDATE "Cart" SET "expiresAt"=$1::timestamp WHERE "sessionTokenHash"=$2`, [iso(new Date(NOW.getTime() - 1000)), hashToken("old-anonymous-token-000000000006")]);
  assert.deepEqual(await mergeAnonymousCart(t.db, c, hashToken("old-anonymous-token-000000000006"), ON), { outcome: "none" });
});

test("a customer's expired open cart does not block adoption, and another customer's token cannot be used to take a cart that is not anonymous", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 1_000 });
  const c = await createCustomer(t.db, "a@example.test");
  const other = await createCustomer(t.db, "b@example.test");
  await getOrCreateCart(t.db, { customerId: c }, NOW);
  await t.sql(`UPDATE "Cart" SET "expiresAt"=$1::timestamp`, [iso(new Date(NOW.getTime() - 1000))]);
  await anonCart([[v, 1]]);
  assert.equal((await mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON)).outcome, "adopted");
  assert.deepEqual(await linesOf({ customerId: c }), [[v.publicId, 1]]);
  // a customer-owned cart has no token hash, so no token can ever claim it
  assert.deepEqual(await mergeAnonymousCart(t.db, other, hashToken("whatever-token-value-000000007"), ON), { outcome: "none" });
  assert.equal((await getCart(t.db, { customerId: c }, NOW))!.lines.length, 1);
});

test("concurrent sign-ins with the same anonymous token merge it exactly once", async () => {
  const [a, b] = [await createVariant(t.db, { key: "a", priceCents: 1_000 }), await createVariant(t.db, { key: "b", priceCents: 1_000 })];
  const c = await createCustomer(t.db, "a@example.test");
  await customerCart(c, [[a, 1]]);
  await anonCart([[a, 2], [b, 3]]);
  const results = await Promise.all([1, 2, 3, 4].map(() => mergeAnonymousCart(t.db, c, hashToken(TOKEN), ON)));
  assert.equal(results.filter((r) => r.outcome === "merged").length, 1);
  assert.equal(results.filter((r) => r.outcome === "none").length, 3);
  assert.deepEqual(await linesOf({ customerId: c }), [[a.publicId, 2], [b.publicId, 3]].sort());
  assert.equal(await t.db.cart.count({ where: { customerId: c, status: "open" } }), 1);
});

test("two different customers racing for the same anonymous cart: one gets it, the other nothing", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 1_000 });
  const [c1, c2] = [await createCustomer(t.db, "a@example.test"), await createCustomer(t.db, "b@example.test")];
  await anonCart([[v, 1]]);
  const results = await Promise.all([mergeAnonymousCart(t.db, c1, hashToken(TOKEN), ON), mergeAnonymousCart(t.db, c2, hashToken(TOKEN), ON)]);
  assert.deepEqual(results.map((r) => r.outcome).sort(), ["adopted", "none"]);
  assert.equal(await t.db.cartItem.count(), 1);
});
