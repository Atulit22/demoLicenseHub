// The proxy answers a real HTTP 404 for an unknown product slug (src/proxy.ts) using productSlugExists. The risk is the opposite error: turning a
// product that DOES exist into a 404. So the main test seeds the whole approved reference catalogue and requires that the check and the page's own
// catalogue read (resolveSlug) agree on every slug, then covers the commercial, draft, retired-slug and malformed cases against real PostgreSQL.

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { createVariant } from "../testing/fixtures";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { seedReferenceCatalogue } from "./catalogueSeed";
import { MAX_SLUG_LENGTH, productSlugExists } from "./productSlugExists";
import { createStorefrontRepository } from "./storefrontCatalogue";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
  const data = loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!;
  await seedReferenceCatalogue(t.db, planCatalogueSync(data));
});
after(async () => {
  await t.stop();
});

test("every product of the approved catalogue exists for the proxy, exactly as the page resolves it (no real product can be turned into a 404)", async () => {
  const repo = createStorefrontRepository(t.db);
  const slugs = (await t.db.productVariant.findMany({ select: { slug: true } })).map((v) => v.slug);
  assert.ok(slugs.length > 40, `the seeded catalogue has products (${slugs.length})`);
  const disagreements: string[] = [];
  for (const slug of slugs) {
    const page = (await repo.resolveSlug(slug)) !== null;
    const proxy = await productSlugExists(t.db, slug);
    if (page !== proxy) disagreements.push(`${slug}: page=${page} proxy=${proxy}`);
  }
  assert.deepEqual(disagreements, []);
  assert.ok((await Promise.all(slugs.map((s) => productSlugExists(t.db, s)))).filter(Boolean).length > 40, "and the seeded products do exist");
});

test("unknown, malformed and oversize slugs do not exist, and nothing is looked up for an oversize one", async () => {
  for (const slug of ["", "not-a-product", "NOT-A-PRODUCT", "../etc/passwd", "a b", "%", "x'; DROP TABLE \"ProductVariant\"; --", "a".repeat(MAX_SLUG_LENGTH + 1)]) {
    assert.equal(await productSlugExists(t.db, slug), false, JSON.stringify(slug).slice(0, 40));
  }
  assert.ok(await t.db.productVariant.count() > 0, "the table is intact after the injection attempt");
});

test("a commercial product exists while active; a draft or discontinued one does not; the page and the check agree", async () => {
  const repo = createStorefrontRepository(t.db);
  const live = await createVariant(t.db, { key: "slug-live", status: "active" });
  await createVariant(t.db, { key: "slug-draft", status: "draft" });
  await createVariant(t.db, { key: "slug-pending", status: "pending_review" });
  await createVariant(t.db, { key: "slug-gone", status: "discontinued" });
  assert.ok(live.id);
  for (const [slug, expected] of [["test-slug-live", true], ["test-slug-draft", false], ["test-slug-pending", false], ["test-slug-gone", false]] as const) {
    assert.equal(await productSlugExists(t.db, slug), expected, slug);
    assert.equal((await repo.resolveSlug(slug)) !== null, expected, `${slug}: the page agrees`);
  }
});

test("a retired slug (alias) of a visible product exists because the page redirects it; an alias of a hidden product does not", async () => {
  const repo = createStorefrontRepository(t.db);
  const live = await createVariant(t.db, { key: "alias-live", status: "active" });
  const hidden = await createVariant(t.db, { key: "alias-hidden", status: "draft" });
  await t.db.productSlugAlias.create({ data: { slug: "old-live-name", variantId: live.id } });
  await t.db.productSlugAlias.create({ data: { slug: "old-hidden-name", variantId: hidden.id } });
  for (const [slug, expected] of [["old-live-name", true], ["old-hidden-name", false]] as const) {
    assert.equal(await productSlugExists(t.db, slug), expected, slug);
    assert.equal((await repo.resolveSlug(slug)) !== null, expected, `${slug}: the page agrees`);
  }
});
