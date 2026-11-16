// Demo seed, mixing guard and reset against real PostgreSQL (throw-away database). Synthetic data only.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { decryptSecret } from "../commerce/security";
import { ensureDemoCustomer, findForeignData, resetDemoData, seedDemoCatalogue } from "../repositories/demoData";
import { createCustomer, createVariant, NOW, TEST_KEY } from "../testing/fixtures";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { DEMO_PRODUCTS, demoKey, generateDemoPassword, isDemoKey } from "./demoSafety";
import { hashNewPassword } from "../auth/password";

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

const CUSTOMER = "demo.customer@example.test";
const TOTAL_KEYS = DEMO_PRODUCTS.reduce((n, p) => n + p.keys, 0);
const seed = async () => {
  await ensureDemoCustomer(t.db, { customerEmail: CUSTOMER, customerPasswordHash: await hashNewPassword(generateDemoPassword()), now: NOW });
  return seedDemoCatalogue(t.db, { encryptionKey: TEST_KEY });
};

test("seed creates a clearly synthetic catalogue, stocked keys and a verified customer", async () => {
  await seed();
  assert.equal(await t.db.productVariant.count(), DEMO_PRODUCTS.length);
  const variants = await t.db.productVariant.findMany({ include: { prices: true } });
  for (const v of variants) {
    assert.equal(v.sourceName, "DEMO DATA ONLY");
    assert.match(v.name, /^Demo /);
    assert.equal(v.status, "active");
    assert.equal(v.prices.length, 1);
  }
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), TOTAL_KEYS);
  const customer = await t.db.customer.findUniqueOrThrow({ where: { email: CUSTOMER } });
  assert.ok(customer.emailVerifiedAt);
  assert.ok(customer.passwordHash && customer.passwordHash !== "");
  assert.equal(customer.passwordHash.includes("fixture"), false);
  // every stored key is encrypted, round-trips with the key, and is a synthetic DEMO key
  const inv = await t.db.licenceInventory.findMany({ select: { keyCiphertext: true } });
  for (const row of inv) {
    assert.equal(row.keyCiphertext.includes("DEMO-"), false, "stored as plaintext");
    assert.equal(isDemoKey(decryptSecret(row.keyCiphertext, TEST_KEY)), true);
  }
});

test("seeding twice adds nothing and never replaces the customer's password", async () => {
  await seed();
  const before = await t.db.customer.findUniqueOrThrow({ where: { email: CUSTOMER }, select: { passwordHash: true } });
  const again = await seed();
  assert.equal(await t.db.productVariant.count(), DEMO_PRODUCTS.length);
  assert.equal(await t.db.licenceInventory.count(), TOTAL_KEYS);
  assert.equal(await t.db.customer.count(), 1);
  assert.deepEqual(await t.db.customer.findUniqueOrThrow({ where: { email: CUSTOMER }, select: { passwordHash: true } }), before);
  assert.ok(again.some((l) => l.includes("synthetic licence keys added: 0")));
});

test("mixing guard: an empty or demo-only database is clean; real customers, their orders or foreign stock are reported", async () => {
  assert.deepEqual(await findForeignData(t.db), []);
  await seed();
  assert.deepEqual(await findForeignData(t.db), []);

  await createCustomer(t.db, "real.person@gmail.com");
  const withCustomer = await findForeignData(t.db);
  assert.equal(withCustomer.length, 1);
  assert.match(withCustomer[0], /non-reserved email domain/);
  await t.reset();

  await seed();
  const foreign = await createVariant(t.db, { key: "realish", priceCents: 1000 });
  const sup = await t.db.supplier.create({ data: { slug: "s", name: "S", type: "distributor" } });
  await t.db.licenceInventory.create({ data: { variantId: foreign.id, supplierId: sup.id, keyCiphertext: "x", keyFingerprint: "f1" } });
  const stock = await findForeignData(t.db);
  assert.equal(stock.length, 1);
  assert.match(stock[0], /not demo products/);
});

test("reset removes only demo rows and leaves a second product, supplier and customer untouched", async () => {
  await seed();
  const other = await createVariant(t.db, { key: "keep-me", priceCents: 500 });
  await createCustomer(t.db, "other@example.test");
  const demoCustomer = await t.db.customer.findUniqueOrThrow({ where: { email: CUSTOMER } });
  const demoVariant = await t.db.productVariant.findFirstOrThrow({ where: { catalogueProductId: "demo-security-pro" } });
  await t.db.cart.create({ data: { customerId: demoCustomer.id, currency: "EUR", items: { create: { variantId: demoVariant.id, quantity: 1, unitPriceCents: 2900, currency: "EUR", priceBasis: "licensehub" } } } });

  const r = await resetDemoData(t.db, [CUSTOMER]);
  // the extra non-demo variant has no inventory, so the database is still "demo only" and the reset proceeds
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await t.db.licenceInventory.count(), 0);
  assert.equal(await t.db.productVariant.count({ where: { sourceName: "DEMO DATA ONLY" } }), 0);
  assert.equal(await t.db.supplier.count({ where: { slug: "demo-supplier" } }), 0);
  assert.equal(await t.db.customer.count({ where: { email: CUSTOMER } }), 0);
  assert.equal(await t.db.cart.count(), 0, "the demo customer's cart is removed too");
  assert.equal(await t.db.productVariant.count({ where: { id: other.id } }), 1, "a non-demo product survives");
  assert.equal(await t.db.customer.count({ where: { email: "other@example.test" } }), 1, "a different customer survives");

  // and the whole thing can be rebuilt
  await seed();
  assert.equal(await t.db.licenceInventory.count(), TOTAL_KEYS);
});

test("reset refuses (changing nothing) once a demo product has been ordered", async () => {
  await seed();
  const customerId = (await t.db.customer.findUniqueOrThrow({ where: { email: CUSTOMER } })).id;
  const variant = await t.db.productVariant.findFirstOrThrow({ where: { catalogueProductId: "demo-security-pro" } });
  await t.db.cart.create({ data: { customerId, currency: "EUR", items: { create: { variantId: variant.id, quantity: 1, unitPriceCents: 2900, currency: "EUR", priceBasis: "licensehub" } } } });

  // simulate a completed purchase: one key no longer available
  await t.db.licenceInventory.updateMany({ where: { variantId: variant.id }, data: { status: "invalid" } });
  const before = { keys: await t.db.licenceInventory.count(), products: await t.db.productVariant.count(), customers: await t.db.customer.count() };
  const r = await resetDemoData(t.db, [CUSTOMER]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /drop and re-create the demo database/);
  assert.deepEqual({ keys: await t.db.licenceInventory.count(), products: await t.db.productVariant.count(), customers: await t.db.customer.count() }, before);
});

test("reset refuses a database holding a real customer and changes nothing", async () => {
  await seed();
  await createCustomer(t.db, "real.person@gmail.com");
  const r = await resetDemoData(t.db, [CUSTOMER]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /non-demo data/);
  assert.equal(await t.db.licenceInventory.count(), TOTAL_KEYS);
  assert.equal(await t.db.customer.count(), 2);
});

test("demoKey is deterministic, so a re-seed after a reset never collides with a different key", () => {
  assert.equal(demoKey("DEMO-OFFICE-1", 1), "DEMO-OFFICE1-ONLY-0001");
});
