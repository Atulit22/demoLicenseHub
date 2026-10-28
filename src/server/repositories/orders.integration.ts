import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { TransitionError } from "../commerce/status";
import { NO_TAX_RULES, parseTaxConfig, type TaxConfig } from "../commerce/tax";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, createCustomer, createVariant, ENABLED_ENV, NOW } from "../testing/fixtures";
import { addCartItem, getOrCreateCart, type CartOwner } from "./carts";
import { createOrderFromCart, getOrderForCustomer, listOrdersForCustomer, transitionStoredOrder } from "./orders";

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

const TAX: TaxConfig = parseTaxConfig(ENABLED_ENV.TAX_RULES_JSON);
const ON = { commerceEnabled: true, now: NOW };

let seq = 0;
async function setup() {
  const n = ++seq;
  const customerId = await createCustomer(t.db, `c${Math.random()}@example.test`);
  const owner: CartOwner = { customerId };
  const a = await createVariant(t.db, { key: `a${n}`, name: "Product A", sku: `TEST-SKU-A-${n}`, priceCents: 10_000 });
  const b = await createVariant(t.db, { key: `b${n}`, name: "Product B", priceCents: 2_999, taxClass: "zero" });
  await getOrCreateCart(t.db, owner, NOW);
  await addCartItem(t.db, owner, a.publicId, 2, ON);
  await addCartItem(t.db, owner, b.publicId, 1, ON);
  return { customerId, owner, a, b, skuA: `TEST-SKU-A-${n}` };
}
const place = (customerId: string, key = "idem-key-00001", taxConfig: TaxConfig = TAX) => createOrderFromCart(t.db, { customerId, idempotencyKey: key, billingAddress: ADDRESS, taxConfig, commerceEnabled: true, now: NOW });
const placed = async (customerId: string, key?: string) => {
  const r = await place(customerId, key);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  return r;
};

test("create order: the server prices every line, calculates tax and totals, and writes order, items, addresses and the first status event", async () => {
  const { customerId, skuA } = await setup();
  const { order, created } = await placed(customerId);
  assert.equal(created, true);
  assert.deepEqual(order.items.map((l) => [l.productName, l.sku, l.quantity, l.unitPriceCents, l.taxRateBps, l.taxCents, l.totalCents]), [
    ["Product A", skuA, 2, 10_000, 2500, 5_000, 25_000],
    ["Product B", null, 1, 2_999, 0, 0, 2_999],
  ]);
  assert.deepEqual([order.subtotalCents, order.discountCents, order.taxCents, order.totalCents], [22_999, 0, 5_000, 27_999]);
  assert.deepEqual([order.status, order.paymentStatus, order.fulfilmentStatus, order.currency], ["pending", "unpaid", "unfulfilled", "EUR"]);
  assert.match(order.orderNumber, /^LH-20300115-[A-Z0-9]{8}$/);
  assert.equal(order.billingAddress.line1, "1 Test Street");
  assert.deepEqual(order.events.map((e) => [e.from, e.to, e.actor]), [[null, "pending", "system"]]);
  assert.equal((await t.db.cart.findFirstOrThrow({ where: { customerId } })).status, "converted"); // the cart is consumed
  assert.equal(await t.db.order.count(), 1);
  assert.equal(await t.db.orderItem.count(), 2);
});

test("order snapshot: changing the product's name, price, SKU and status afterwards does not change the order", async () => {
  const { customerId, a, skuA } = await setup();
  const { order } = await placed(customerId);
  const before = JSON.stringify(await getOrderForCustomer(t.db, customerId, order.id));

  await t.db.productVariant.update({ where: { id: a.id }, data: { name: "Renamed Product", sku: "TEST-NEW-SKU", status: "discontinued", platforms: ["macOS"], termMonths: 36 } });
  await t.db.variantPrice.updateMany({ where: { variantId: a.id }, data: { sellingPriceCents: 99_999 } });

  const old = (await getOrderForCustomer(t.db, customerId, order.id))!;
  assert.equal(JSON.stringify(old), before); // byte-for-byte the same
  assert.deepEqual([old.items[0].productName, old.items[0].sku, old.items[0].unitPriceCents, old.items[0].productSnapshot.platforms, old.items[0].productSnapshot.termMonths], ["Product A", skuA, 10_000, ["Windows"], null]);

  await t.db.cartItem.deleteMany(); // (a product still in a cart cannot be deleted)
  await t.db.productVariant.delete({ where: { id: a.id } }); // even deleting the product keeps the history
  const gone = (await getOrderForCustomer(t.db, customerId, order.id))!;
  assert.deepEqual([gone.items[0].productName, gone.items[0].unitPriceCents, gone.totalCents], ["Product A", 10_000, 27_999]);
  assert.equal((await t.db.orderItem.findFirstOrThrow({ where: { productName: "Product A" } })).variantId, null);
});

test("addresses on an order are snapshots: editing the customer's address later does not change the order", async () => {
  const { customerId } = await setup();
  const addr = await t.db.address.create({ data: { customerId, kind: "billing", ...ADDRESS } });
  const { order } = await placed(customerId);
  await t.db.address.update({ where: { id: addr.id }, data: { city: "Elsewhere" } });
  assert.equal((await getOrderForCustomer(t.db, customerId, order.id))!.billingAddress.city, "Testville");
});

test("idempotency: the same key returns the same order; one order is stored", async () => {
  const { customerId } = await setup();
  const first = await placed(customerId, "idem-key-AAAA1");
  const again = await placed(customerId, "idem-key-AAAA1");
  assert.equal(again.created, false);
  assert.equal(again.order.id, first.order.id);
  assert.equal(await t.db.order.count(), 1);
});

test("idempotency under concurrency: parallel identical requests create exactly one order", async () => {
  const { customerId } = await setup();
  const results = await Promise.all(Array.from({ length: 6 }, () => place(customerId, "idem-key-RACE1")));
  assert.ok(results.every((r) => r.ok));
  assert.equal(new Set(results.map((r) => r.ok && r.order.id)).size, 1);
  assert.equal(results.filter((r) => r.ok && r.created).length, 1);
  assert.equal(await t.db.order.count(), 1);
  assert.equal(await t.db.orderItem.count(), 2);
});

test("the same key from another customer is a different order (keys are per customer)", async () => {
  const one = await setup();
  const two = await setup();
  const a = await placed(one.customerId, "idem-shared-key");
  const b = await placed(two.customerId, "idem-shared-key");
  assert.notEqual(a.order.id, b.order.id);
});

test("transaction rollback: if anything fails while writing the order, nothing is written and the cart stays open", async () => {
  const { customerId } = await setup();
  await t.sql(`CREATE FUNCTION fail_item() RETURNS trigger AS $$ BEGIN IF NEW."productName" = 'Product B' THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER fail_item BEFORE INSERT ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION fail_item()`);
  await assert.rejects(place(customerId, "idem-key-ROLL1"), /simulated failure/);
  assert.deepEqual([await t.db.order.count(), await t.db.orderItem.count(), await t.db.orderStatusEvent.count()], [0, 0, 0]);
  assert.equal((await t.db.cart.findFirstOrThrow({ where: { customerId } })).status, "open");
  await t.sql(`DROP TRIGGER fail_item ON "OrderItem"`);
  assert.ok((await place(customerId, "idem-key-ROLL1")).ok); // the same key works once the fault is gone
});

test("domain refusals write nothing: empty cart, moved price, unorderable product, no tax rule", async () => {
  const empty = await createCustomer(t.db, "empty@example.test");
  assert.deepEqual(await place(empty), { ok: false, error: { code: "empty_cart" } });

  const { customerId, a, b } = await setup();
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=10500 WHERE "variantId"='${a.id}'`);
  const moved = await place(customerId, "idem-key-MOVE1");
  assert.deepEqual(!moved.ok && moved.error, { code: "price_changed", variantId: a.id, snapshotCents: 10_000, currentCents: 10_500 });
  await t.sql(`UPDATE "VariantPrice" SET "sellingPriceCents"=10000 WHERE "variantId"='${a.id}'`);

  await t.sql(`UPDATE "ProductVariant" SET availability='out_of_stock' WHERE id='${b.id}'`);
  const oos = await place(customerId, "idem-key-OOS01");
  assert.deepEqual(!oos.ok && [oos.error.code, "reason" in oos.error && oos.error.reason], ["not_orderable", "out_of_stock"]);
  await t.sql(`UPDATE "ProductVariant" SET availability='in_stock' WHERE id='${b.id}'`);

  const noTax = await place(customerId, "idem-key-TAX01", NO_TAX_RULES);
  assert.deepEqual(!noTax.ok && noTax.error.code, "tax_unavailable");
  const off = await createOrderFromCart(t.db, { customerId, idempotencyKey: "idem-key-OFF01", billingAddress: ADDRESS, taxConfig: TAX, commerceEnabled: false, now: NOW });
  assert.deepEqual(!off.ok && off.error.code, "not_orderable");
  assert.equal(await t.db.order.count(), 0);
  assert.equal((await t.db.cart.findFirstOrThrow({ where: { customerId } })).status, "open"); // still open, still retryable
});

test("status events: every change is persisted with its previous and new status and who made it; refused moves write nothing", async () => {
  const { customerId } = await setup();
  const { order } = await placed(customerId);
  const o2 = (await transitionStoredOrder(t.db, order.id, "payment_pending", { id: "customer:test" }, "start", NOW))!;
  assert.equal(o2.status, "payment_pending");
  assert.equal(o2.placedAt?.getTime(), NOW.getTime());
  await assert.rejects(transitionStoredOrder(t.db, order.id, "completed", { id: "admin:x" }, null, NOW), TransitionError);
  await assert.rejects(transitionStoredOrder(t.db, order.id, "paid", { id: "admin:x" }, null, NOW), TransitionError); // payment is not paid
  const cancelled = (await transitionStoredOrder(t.db, order.id, "cancelled", { id: "customer:test" }, "changed my mind", NOW))!;
  const stored = (await getOrderForCustomer(t.db, customerId, order.id))!;
  assert.equal(stored.status, "cancelled");
  assert.deepEqual(stored.events.map((e) => [e.from, e.to, e.actor, e.reason]), [[null, "pending", "system", "order created"], ["pending", "payment_pending", "customer:test", "start"], ["payment_pending", "cancelled", "customer:test", "changed my mind"]]);
  assert.equal(cancelled.events.length, 3);
  await assert.rejects(transitionStoredOrder(t.db, order.id, "payment_pending", { id: "x" }, null, NOW), TransitionError); // cancelled is final
  assert.equal(await transitionStoredOrder(t.db, "no-such-order", "cancelled", { id: "x" }, null, NOW), null);
  assert.equal(await t.db.orderStatusEvent.count(), 3);
});

test("concurrent status changes are serialised by the order lock: only one valid transition wins", async () => {
  const { customerId } = await setup();
  const { order } = await placed(customerId);
  const attempts = await Promise.allSettled([
    transitionStoredOrder(t.db, order.id, "payment_pending", { id: "a" }, null, NOW),
    transitionStoredOrder(t.db, order.id, "cancelled", { id: "b" }, null, NOW),
    transitionStoredOrder(t.db, order.id, "failed", { id: "c" }, null, NOW),
  ]);
  const final = (await getOrderForCustomer(t.db, customerId, order.id))!;
  assert.equal(final.events.length, 1 + attempts.filter((a) => a.status === "fulfilled").length); // no event for a refused move
  assert.ok(final.events.every((e, i) => i === 0 || e.from === final.events[i - 1].to)); // a clean chain, no forks
});

test("orders are private to their customer; listing is bounded and cursor-paged without loading items", async () => {
  const one = await setup();
  const two = await setup();
  const mine = await placed(one.customerId, "idem-key-PRIV1");
  assert.equal(await getOrderForCustomer(t.db, two.customerId, mine.order.id), null);
  assert.equal(await getOrderForCustomer(t.db, one.customerId, "nope"), null);
  assert.deepEqual((await listOrdersForCustomer(t.db, two.customerId)).orders, []);

  for (let i = 0; i < 4; i++) {
    await getOrCreateCart(t.db, one.owner, NOW);
    await addCartItem(t.db, one.owner, one.a.publicId, 1, ON);
    await placed(one.customerId, `idem-page-key-${i}`);
  }
  const p1 = await listOrdersForCustomer(t.db, one.customerId, { limit: 2 });
  assert.equal(p1.orders.length, 2);
  assert.ok(p1.nextCursor);
  const p2 = await listOrdersForCustomer(t.db, one.customerId, { limit: 2, cursor: p1.nextCursor! });
  const p3 = await listOrdersForCustomer(t.db, one.customerId, { limit: 2, cursor: p2.nextCursor! });
  const ids = [...p1.orders, ...p2.orders, ...p3.orders].map((o) => o.id);
  assert.equal(new Set(ids).size, 5);
  assert.equal(p3.nextCursor, null);
  assert.ok(p1.orders[0].itemCount >= 1 && !("items" in p1.orders[0]));
  assert.equal((await listOrdersForCustomer(t.db, one.customerId, { limit: 9999 })).orders.length, 5); // capped, not unbounded
});
