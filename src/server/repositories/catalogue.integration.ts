// Integration tests against a real PostgreSQL: product, supplier, customer and address repositories, the
// seed (including running it twice and running it after an upgrade of an existing database), and the
// database constraints that back the TypeScript rules. Run with `npm run test:integration`.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { orderability } from "../commerce/variant";
import { migrationNames, startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createCustomer as makeCustomer, createVariant, NOW } from "../testing/fixtures";
import { seedReferenceCatalogue } from "./catalogueSeed";
import { seedLegacyCatalogue } from "../testing/legacySeed";
import { addAddress, createCustomer, CustomerError, deleteAddress, getAddress, getCustomerByEmail, listAddresses, snapshotAddress, updateCustomerProfile } from "./customers";
import { getVariantByPublicId, getVariantsByIds } from "./products";
import { addSupplierCost, createSupplier, getSuppliersForVariant, marginForVariant, recordSupplierAvailability, setAgreementConfirmed, setSupplierActive, SupplierError, upsertSupplierProduct } from "./suppliers";
import { stockLicenceKey } from "./licences";
import { TEST_KEY } from "../testing/fixtures";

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

const plan = () => planCatalogueSync(loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!);

// ---------- products ----------

test("a fully commercial variant loads with its server-side price, supplier authorisation and licence facts", async () => {
  const v = await createVariant(t.db, { key: "a", priceCents: 12_345, sku: "TEST-SKU-A" });
  const loaded = (await getVariantByPublicId(t.db, v.publicId))!;
  assert.deepEqual([loaded.id, loaded.sku, loaded.status, loaded.origin, loaded.availability, loaded.resaleAuthorised], [v.id, "TEST-SKU-A", "active", "commercial", "in_stock", true]);
  assert.deepEqual(loaded.price, { currency: "EUR", referencePriceCents: null, sellingPriceCents: 12_345, listPriceCents: null, priceBasis: "licensehub", taxInclusive: false });
  assert.deepEqual([loaded.licenceType, loaded.devices, loaded.platforms, loaded.publisherName, loaded.categorySlug], ["perpetual", 1, ["Windows"], "Test Publisher", "test-category"]);
  assert.deepEqual(orderability(loaded, true), { orderable: true, unitPriceCents: 12_345, currency: "EUR", taxInclusive: false });
  assert.deepEqual(orderability(loaded, false), { orderable: false, reason: "commerce_disabled" });
});

test("every missing condition makes a real database record non-purchasable", async () => {
  const cases: Array<[Parameters<typeof createVariant>[1], string]> = [
    [{ key: "draft", status: "draft" }, "not_active"],
    [{ key: "inactive", status: "inactive" }, "not_active"],
    [{ key: "discontinued", status: "discontinued" }, "not_active"],
    [{ key: "reference", origin: "reference" }, "reference_only"],
    [{ key: "nosupplier", supplier: "none" }, "resale_not_authorised"],
    [{ key: "unconfirmed", supplier: "unconfirmed" }, "resale_not_authorised"],
    [{ key: "noprice", priceCents: null }, "no_selling_price"],
    [{ key: "pubprice", priceBasis: "publisher_reference" as const, priceCents: null }, "no_selling_price"],
    [{ key: "oos", availability: "out_of_stock" }, "out_of_stock"],
    [{ key: "zero", stockQuantity: 0 }, "out_of_stock"],
    [{ key: "unknown", availability: "unknown" }, "unavailable"],
  ];
  for (const [opts, reason] of cases) {
    const v = await createVariant(t.db, opts);
    assert.deepEqual(orderability((await getVariantByPublicId(t.db, v.publicId))!, true), { orderable: false, reason }, opts.key);
  }
});

test("a publisher reference price in the database is information only and never a selling price", async () => {
  const v = await createVariant(t.db, { key: "ref", priceCents: null });
  await t.db.variantPrice.create({ data: { variantId: v.id, currency: "EUR", referencePriceCents: 9_900 } });
  const loaded = (await getVariantByPublicId(t.db, v.publicId))!;
  assert.equal(loaded.price?.referencePriceCents, 9_900);
  assert.equal(loaded.price?.sellingPriceCents, null);
  assert.deepEqual(orderability(loaded, true), { orderable: false, reason: "no_selling_price" });
});

test("licence-key products derive stock from available keys; an empty key table leaves tracked stock alone", async () => {
  const keyed = await createVariant(t.db, { key: "keyed" });
  const tracked = await createVariant(t.db, { key: "tracked", stockQuantity: 5 });
  assert.equal((await getVariantByPublicId(t.db, keyed.publicId))!.stockQuantity, null); // no keys yet: not tracked, not invented
  assert.equal((await getVariantByPublicId(t.db, tracked.publicId))!.stockQuantity, 5);
  await stockLicenceKey(t.db, { variantId: keyed.id, plaintextKey: "TEST-KEY-1" }, TEST_KEY);
  await stockLicenceKey(t.db, { variantId: keyed.id, plaintextKey: "TEST-KEY-2" }, TEST_KEY);
  assert.equal((await getVariantByPublicId(t.db, keyed.publicId))!.stockQuantity, 2);
  await t.db.licenceInventory.updateMany({ where: { variantId: keyed.id }, data: { status: "invalid" } });
  const sold = (await getVariantByPublicId(t.db, keyed.publicId))!;
  assert.equal(sold.stockQuantity, 0); // keys exist but none can be sold
  assert.deepEqual(orderability(sold, true), { orderable: false, reason: "out_of_stock" });
});

test("loading many variants is bounded and needs a fixed number of queries, not one per variant", async () => {
  const made = [];
  for (let i = 0; i < 12; i++) made.push(await createVariant(t.db, { key: `bulk${i}` }));
  const queries: string[] = [];
  const counted = t.db.$extends({ query: { $allOperations: async ({ model, operation, args, query }) => (queries.push(`${model}.${operation}`), query(args)) } });
  const out = await getVariantsByIds(counted as never, made.map((m) => m.id));
  assert.equal(out.length, 12);
  assert.deepEqual(queries.sort(), ["ProductVariant.findMany", "undefined.$queryRaw"]); // two queries: the products, and one grouped key count
  assert.deepEqual(await getVariantsByIds(t.db, []), []);
  assert.deepEqual(await getVariantsByIds(t.db, ["nope"]), []);
});

// ---------- suppliers ----------

test("supplier agreement, activity and mapping decide resale authorisation; costs keep history", async () => {
  const v = await createVariant(t.db, { key: "sup", supplier: "none", priceCents: 10_000 });
  const supplier = await createSupplier(t.db, { slug: "test-s1", name: "Test S1", type: "distributor" });
  assert.equal(supplier.agreementConfirmed, false);
  const sp = await upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: "TEST-SUP-1", variantId: v.id, mappingStatus: "mapped" });
  const authorised = async () => (await getVariantByPublicId(t.db, v.publicId))!.resaleAuthorised;
  assert.equal(await authorised(), false); // mapped, but no agreement
  await setAgreementConfirmed(t.db, supplier.id, true);
  assert.equal(await authorised(), true);
  await setSupplierActive(t.db, supplier.id, false);
  assert.equal(await authorised(), false);
  await setSupplierActive(t.db, supplier.id, true);
  await upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: "TEST-SUP-1", variantId: null, mappingStatus: "unmapped" });
  assert.equal(await authorised(), false);
  await upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: "TEST-SUP-1", variantId: v.id, mappingStatus: "mapped" });

  await addSupplierCost(t.db, { supplierProductId: sp.id, costCents: 7_000, currency: "EUR", validFrom: new Date("2030-01-01") });
  await addSupplierCost(t.db, { supplierProductId: sp.id, costCents: 8_000, currency: "EUR", validFrom: new Date("2030-03-01") });
  await recordSupplierAvailability(t.db, { supplierProductId: sp.id, status: "in_stock", quantity: 40, observedAt: new Date("2030-01-10") });
  const [view] = await getSuppliersForVariant(t.db, v.id, new Date("2030-02-01"));
  assert.deepEqual([view.currentCost, view.latestAvailability, view.active, view.agreementConfirmed], [{ costCents: 7_000, currency: "EUR" }, { status: "in_stock", quantity: 40 }, true, true]);
  assert.equal((await getSuppliersForVariant(t.db, v.id, new Date("2030-04-01")))[0].currentCost?.costCents, 8_000);
  assert.deepEqual(await marginForVariant(t.db, v.id, new Date("2030-02-01")), { marginCents: 3_000, marginBps: 3000 });
  assert.equal(await marginForVariant(t.db, (await createVariant(t.db, { key: "nocost" })).id), null); // a price but no cost: no margin
});

test("invalid supplier mappings are refused; a supplier SKU is unique per supplier", async () => {
  const supplier = await createSupplier(t.db, { slug: "test-s2", name: "Test S2", type: "supplier" });
  await assert.rejects(upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: "X", variantId: null, mappingStatus: "mapped" }), SupplierError);
  await assert.rejects(upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: " ", variantId: null, mappingStatus: "unmapped" }), SupplierError);
  await upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: "X", variantId: null, mappingStatus: "unmapped" });
  await upsertSupplierProduct(t.db, { supplierId: supplier.id, supplierSku: "X", variantId: null, mappingStatus: "rejected" }); // upsert, not a duplicate
  assert.equal(await t.db.supplierProduct.count(), 1);
});

// ---------- customers and addresses ----------

const ADDR = { name: "Ann Test", company: "Test Ltd", line1: "1 Test St", line2: null, city: "Testville", region: null, postalCode: "T1", countryCode: "XX", vatId: "TESTVAT123" };

test("customers: email is normalised and unique; profile updates; unknown ids are absent", async () => {
  const c = await createCustomer(t.db, { email: " Ann@Example.TEST ", name: "Ann", countryCode: "XX" });
  assert.equal(c.email, "ann@example.test");
  await assert.rejects(createCustomer(t.db, { email: "ann@example.test" }), (e: unknown) => e instanceof CustomerError && e.code === "email_taken");
  assert.equal((await getCustomerByEmail(t.db, "ANN@example.test"))?.id, c.id);
  assert.equal((await updateCustomerProfile(t.db, c.id, { name: "Ann B" })).name, "Ann B");
  await assert.rejects(updateCustomerProfile(t.db, "missing", { name: "x" }), (e: unknown) => e instanceof CustomerError && e.code === "not_found");
  const row = await t.sql(`SELECT "passwordHash" FROM "Customer" WHERE id=$1`, [c.id]);
  assert.equal(row.rows[0].passwordHash, null); // no credentials are written in this phase
});

test("addresses are owner-scoped: another customer's id never reaches them; defaults are replaced atomically", async () => {
  const a = await makeCustomer(t.db, "a@example.test");
  const b = await makeCustomer(t.db, "b@example.test");
  const first = await addAddress(t.db, a, "billing", ADDR, true);
  const second = await addAddress(t.db, a, "billing", { ...ADDR, city: "Second" }, true);
  assert.equal((await listAddresses(t.db, a, "billing")).filter((x) => x.isDefault).map((x) => x.id).join(), second.id);
  assert.equal(await getAddress(t.db, b, first.id), null); // not b's
  assert.equal(await deleteAddress(t.db, b, first.id), false);
  assert.equal((await getAddress(t.db, a, first.id))?.vatId, "TESTVAT123");
  assert.equal(await deleteAddress(t.db, a, first.id), true);
  assert.deepEqual(snapshotAddress({ ...ADDR }), ADDR);
  assert.equal(snapshotAddress(ADDR) === ADDR, false); // a copy, not the same object
});

// ---------- seed ----------

test("the seed writes 54 reference variants and nothing commercial; running it twice duplicates nothing", async () => {
  await seedReferenceCatalogue(t.db, plan());
  const count = async () => ({
    variants: await t.db.productVariant.count(), families: await t.db.productFamily.count(), publishers: await t.db.publisher.count(), categories: await t.db.category.count(),
    prices: await t.db.variantPrice.count(), suppliers: await t.db.supplier.count(), supplierProducts: await t.db.supplierProduct.count(), inventory: await t.db.licenceInventory.count(),
    customers: await t.db.customer.count(), orders: await t.db.order.count(), carts: await t.db.cart.count(),
  });
  const once = await count();
  assert.deepEqual(once, { variants: 54, families: 49, publishers: 4, categories: 6, prices: 0, suppliers: 0, supplierProducts: 0, inventory: 0, customers: 0, orders: 0, carts: 0 });
  await seedReferenceCatalogue(t.db, plan());
  assert.deepEqual(await count(), once);
  const states = await t.db.productVariant.groupBy({ by: ["status", "origin", "availability"], _count: true });
  assert.deepEqual(states.map((s) => [s.status, s.origin, s.availability, s._count]), [["inactive", "reference", "unknown", 54]]);
  assert.equal(await t.db.productVariant.count({ where: { OR: [{ sku: { not: null } }, { stockQuantity: { not: null } }] } }), 0);
  const w = await getVariantByPublicId(t.db, "ms-windows-11-pro");
  assert.ok(w && orderability(w, true).orderable === false);
});

test("re-seeding never overwrites commercial data on an existing row", async () => {
  await seedReferenceCatalogue(t.db, plan());
  const v = (await getVariantByPublicId(t.db, "ms-windows-11-pro"))!;
  await t.db.productVariant.update({ where: { id: v.id }, data: { status: "active", origin: "commercial", availability: "in_stock", sku: "TEST-PROMOTED", stockQuantity: 9, taxClass: "standard" } });
  await t.db.variantPrice.create({ data: { variantId: v.id, currency: "EUR", sellingPriceCents: 5_000, priceBasis: "licensehub" } });
  await seedReferenceCatalogue(t.db, plan());
  const after = (await getVariantByPublicId(t.db, "ms-windows-11-pro"))!;
  assert.deepEqual([after.status, after.origin, after.availability, after.sku, after.stockQuantity, after.taxClass, after.price?.sellingPriceCents], ["active", "commercial", "in_stock", "TEST-PROMOTED", 9, "standard", 5_000]);
  assert.equal(await t.db.productVariant.count(), 54);
});

test("migrations: the whole chain applies from a clean database, and an already-seeded database upgrades without losing data", async () => {
  const names = migrationNames();
  assert.ok(names.length >= 3);
  const older = await startTestDatabase({ migrate: false });
  try {
    await older.migrate(names.slice(0, 2)); // the schema as it was in the early phases
    await seedLegacyCatalogue((q, v) => older.sql(q, v), plan()); // an existing, seeded development database (only the columns that existed then)
    const before = (await older.sql(`SELECT count(*)::int AS n FROM "ProductVariant"`)).rows[0].n;
    await older.migrate(names.slice(2)); // upgrade
    assert.equal((await older.sql(`SELECT count(*)::int AS n FROM "ProductVariant"`)).rows[0].n, before);
    await seedReferenceCatalogue(older.db, plan()); // idempotent on the upgraded database too
    assert.equal(await older.db.productVariant.count(), 54);
    assert.equal(await older.db.order.count(), 0);
    const cols = (await older.sql(`SELECT column_name FROM information_schema.columns WHERE table_name='Order' AND column_name='idempotencyKey'`)).rows.length;
    assert.equal(cols, 1);
  } finally {
    await older.stop();
  }
});

// ---------- database constraints (the same rules the TypeScript enforces, held by the database too) ----------

test("constraints reject what code must never write: bad prices, duplicate SKUs/slugs, bad statuses, orphan rows", async () => {
  const v = await createVariant(t.db, { key: "c1", sku: "TEST-SKU-C1" });
  await assert.rejects(t.sql(`INSERT INTO "VariantPrice"(id,"variantId",currency,"sellingPriceCents","priceBasis","updatedAt") VALUES ('x','${v.id}','USD',5,'publisher_reference',now())`), /VariantPrice_no_publisher_selling_price/);
  await assert.rejects(createVariant(t.db, { key: "c2", sku: "TEST-SKU-C1" }), /Unique constraint/); // SKU unique
  await assert.rejects(t.sql(`UPDATE "ProductVariant" SET status='bogus' WHERE id='${v.id}'`), /invalid input value for enum/); // typed status
  await assert.rejects(t.sql(`INSERT INTO "ProductVariant"(id,"catalogueProductId","familyId",slug,name,"updatedAt") VALUES ('o','o','no-such-family','o','o',now())`), /foreign key/);
  await assert.rejects(t.sql(`INSERT INTO "Payment"(id,"orderId",provider,"idempotencyKey","amountCents",currency,"updatedAt") VALUES ('p','no-order','x','k',1,'EUR',now())`), /foreign key/);
});

test("constraints on orders, payments, licences and idempotency hold in the database", async () => {
  const cust = await makeCustomer(t.db, "c@example.test");
  const order = (id: string, key: string | null, total = 1125) => t.sql(`INSERT INTO "Order"(id,"orderNumber","customerId",currency,"subtotalCents","discountCents","taxCents","totalCents","taxBasis","billingAddress","idempotencyKey","updatedAt") VALUES ('${id}','${id}','${cust}','EUR',1000,100,225,${total},'r','{}',${key ? `'${key}'` : "NULL"},now())`);
  await order("o1", "key-1");
  await assert.rejects(order("o2", "key-1"), /Order_customerId_idempotencyKey_key/); // a repeated key is the same order
  await assert.rejects(order("o3", null, 999), /Order_total_adds_up/);
  await order("o4", null);
  await order("o5", null); // NULL keys never collide
  const v = await createVariant(t.db, { key: "lic" });
  await assert.rejects(t.sql(`INSERT INTO "LicenceInventory"(id,"variantId",status,"keyCiphertext","keyFingerprint","updatedAt") VALUES ('l','${v.id}','reserved','c','f',now())`), /LicenceInventory_reserved_has_item/);
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "TEST-DUP" }, TEST_KEY);
  await assert.rejects(stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "  TEST-DUP " }, TEST_KEY), /already in the inventory/);
});

test("index review: every access path the repositories use is covered by an index or a unique constraint", async () => {
  const idx = (await t.sql(`SELECT indexdef FROM pg_indexes WHERE schemaname='public'`)).rows.map((r) => r.indexdef as string).join("\n");
  for (const needle of [
    `ON public."ProductVariant" USING btree ("catalogueProductId")`, `ON public."ProductVariant" USING btree (slug)`, `ON public."ProductVariant" USING btree (sku)`, `ON public."ProductVariant" USING btree ("familyId")`,
    `ON public."ProductFamily" USING btree ("publisherId")`, `ON public."ProductFamily" USING btree ("categoryId")`, `ON public."SupplierProduct" USING btree ("supplierId", "supplierSku")`, `ON public."SupplierProduct" USING btree ("variantId")`,
    `ON public."Customer" USING btree (email)`, `ON public."Order" USING btree ("orderNumber")`, `ON public."Order" USING btree ("customerId", "idempotencyKey")`, `ON public."Order" USING btree ("customerId", "createdAt")`,
    `ON public."Payment" USING btree (provider, "providerPaymentId")`, `ON public."Payment" USING btree ("idempotencyKey")`, `ON public."PaymentWebhookEvent" USING btree (provider, "eventId")`,
    `ON public."LicenceInventory" USING btree ("keyFingerprint")`, `ON public."LicenceInventory" USING btree ("variantId", status)`, `ON public."LicenceAssignment" USING btree ("inventoryId")`,
    `ON public."Cart" USING btree ("sessionTokenHash")`, `ON public."Cart" USING btree (status, "expiresAt")`,
  ]) assert.ok(idx.includes(needle), `missing index ${needle}`);
  void NOW;
});

test("no drift: after every migration is applied, the database matches schema.prisma exactly", async () => {
  // Prisma compares the live (migrated) database with the schema file; any difference exits non-zero.
  const run = () =>
    execFileSync(process.execPath, [join(process.cwd(), "node_modules", "prisma", "build", "index.js"), "migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: t.url },
      encoding: "utf8",
      stdio: "pipe",
    });
  assert.doesNotThrow(run);
  // The check is not vacuous: a column the schema does not know about is detected.
  await t.sql(`ALTER TABLE "Cart" ADD COLUMN "driftcheck" TEXT`);
  assert.throws(run);
  await t.sql(`ALTER TABLE "Cart" DROP COLUMN "driftcheck"`);
  assert.doesNotThrow(run);
});
