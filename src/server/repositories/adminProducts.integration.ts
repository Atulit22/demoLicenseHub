// Admin product creation and duplication against real PostgreSQL, and what the storefront shows as the product moves
// through draft -> active -> inactive/discontinued. The storefront repository here is the one the website uses.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { AdminRuleError } from "../admin/rules";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createVariant, NOW } from "../testing/fixtures";
import { createProduct, duplicateProduct, setProductPrice, updateProduct, type ProductCreate } from "./adminCatalogue";
import { createStorefrontRepository } from "./storefrontCatalogue";

const ACTOR = { adminId: "test-admin", adminEmail: "ops@example.test", correlationId: null };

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

async function base(): Promise<ProductCreate> {
  await createVariant(t.db, { key: "seed" });
  const [publisher, category] = await Promise.all([t.db.publisher.findFirstOrThrow(), t.db.category.findFirstOrThrow()]);
  return { name: "Studio Suite", slug: "studio-suite", publisherId: publisher.id, categoryId: category.id, subcategoryId: null, variantLabel: "1 device", shortDescription: "A suite.", description: null, platforms: ["Windows"], licenceType: "perpetual", termMonths: null, region: "EU" };
}
const price = { currency: "EUR", referencePriceCents: null, sellingPriceCents: 4_900, listPriceCents: 6_900, taxInclusive: false };

test("a new product is a server-owned draft: commercial, unpriced, unknown availability, audited, and invisible to the storefront", async () => {
  const input = await base();
  const row = await createProduct(t.db, ACTOR, input);
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { id: row.id } });
  assert.deepEqual([v.status, v.origin, v.availability, v.sku], ["draft", "commercial", "unknown", null]);
  assert.equal(await t.db.variantPrice.count({ where: { variantId: row.id } }), 0);
  assert.equal((await t.db.adminAuditLog.findMany({ where: { action: "product.create", entityId: row.id } })).length, 1);
  assert.equal(await createStorefrontRepository(t.db).resolveSlug("studio-suite"), null);
});

test("creation refuses an unknown publisher or category, a mismatched subcategory and a duplicate slug, leaving nothing behind", async () => {
  const input = await base();
  const families = await t.db.productFamily.count();
  await assert.rejects(createProduct(t.db, ACTOR, { ...input, publisherId: "missing" }), (e: unknown) => e instanceof AdminRuleError && e.code === "not_found");
  await assert.rejects(createProduct(t.db, ACTOR, { ...input, categoryId: "missing" }), (e: unknown) => e instanceof AdminRuleError && e.code === "not_found");
  const other = await t.db.category.create({ data: { slug: "other-cat", name: "Other" } });
  const sub = await t.db.subcategory.create({ data: { slug: "other-sub", name: "Other sub", categoryId: other.id } });
  await assert.rejects(createProduct(t.db, ACTOR, { ...input, subcategoryId: sub.id }), (e: unknown) => e instanceof AdminRuleError && e.code === "invalid_hierarchy");
  await createProduct(t.db, ACTOR, input);
  await assert.rejects(createProduct(t.db, ACTOR, input), (e: unknown) => e instanceof AdminRuleError && e.code === "conflict");
  assert.equal(await t.db.productFamily.count(), families + 1, "failed creations must not leave an orphan family");
});

test("publish, reprice, unpublish and archive are all reflected by the storefront", async () => {
  const row = await createProduct(t.db, ACTOR, await base());
  const shop = createStorefrontRepository(t.db);
  assert.equal(await shop.resolveSlug("studio-suite"), null, "draft: hidden");

  await setProductPrice(t.db, ACTOR, row.id, price, NOW);
  await updateProduct(t.db, ACTOR, row.id, { status: "active" }, { canApprove: true });
  const live = await shop.resolveSlug("studio-suite");
  assert.equal(live?.product.priceCents, 4_900, "published: visible at the admin's price");

  await setProductPrice(t.db, ACTOR, row.id, { ...price, sellingPriceCents: 3_900, listPriceCents: null }, NOW);
  assert.equal((await shop.resolveSlug("studio-suite"))?.product.priceCents, 3_900, "repriced: new price shown");

  await updateProduct(t.db, ACTOR, row.id, { status: "inactive" }, { canApprove: true });
  assert.equal(await shop.resolveSlug("studio-suite"), null, "unpublished: hidden");

  await updateProduct(t.db, ACTOR, row.id, { status: "active" }, { canApprove: true });
  assert.ok(await shop.resolveSlug("studio-suite"));
  await updateProduct(t.db, ACTOR, row.id, { status: "discontinued" }, { canApprove: true });
  assert.equal(await shop.resolveSlug("studio-suite"), null, "archived (discontinued): hidden, row and history kept");
  assert.equal(await t.db.productVariant.count({ where: { id: row.id } }), 1);
});

test("a duplicate copies content only: new slug, draft, no SKU, no price, original untouched", async () => {
  const row = await createProduct(t.db, ACTOR, await base());
  await t.db.productVariant.update({ where: { id: row.id }, data: { sku: "STUDIO-1", bestSeller: true, featured: true } });
  await setProductPrice(t.db, ACTOR, row.id, price, NOW);
  const copy = await duplicateProduct(t.db, ACTOR, row.id);
  const second = await duplicateProduct(t.db, ACTOR, row.id);
  assert.deepEqual([copy.slug, second.slug], ["studio-suite-copy", "studio-suite-copy-2"]);
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { id: copy.id }, include: { prices: true } });
  assert.deepEqual([v.status, v.origin, v.sku, v.bestSeller, v.featured, v.prices.length, v.availability], ["draft", "commercial", null, false, false, 0, "unknown"]);
  assert.equal(v.familyId, (await t.db.productVariant.findUniqueOrThrow({ where: { id: row.id } })).familyId);
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: row.id } })).sku, "STUDIO-1");
  assert.equal((await t.db.adminAuditLog.findMany({ where: { action: "product.duplicate" } })).length, 2);
  await assert.rejects(duplicateProduct(t.db, ACTOR, "missing"), (e: unknown) => e instanceof AdminRuleError && e.code === "not_found");
});
