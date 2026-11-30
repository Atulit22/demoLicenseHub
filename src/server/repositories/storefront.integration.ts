// The storefront reads PostgreSQL. These tests run the real storefront repository against a real database seeded from the
// approved catalogue and check, in order: it agrees with the in-memory reference implementation on every query shape;
// the seed is idempotent and never overwrites commercial data; an administrator's change reaches the storefront;
// reference products can never be ordered; and the number of queries per page does not grow with the catalogue.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { createInMemoryRepository, type CatalogueRepository } from "../../lib/catalogue/repository";
import { setCatalogueRepository } from "../../lib/catalogue/source";
import { buildNavMenus } from "../../lib/navigation";
import { PRIMARY_NAVIGATION } from "../../lib/navigation.config";
import { isOrderable } from "../../lib/format";
import type { CatalogueData, CatalogueQuery, ProductView } from "../../types/catalogue";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createVariant } from "../testing/fixtures";
import { createProduct, setProductAvailability, setProductPrice, updateFamily, updateProduct } from "./adminCatalogue";
import { seedReferenceCatalogue } from "./catalogueSeed";
import { setHideTestFixtures } from "./fixtureVisibility";
import { productSlugExists } from "./productSlugExists";
import { createStorefrontRepository } from "./storefrontCatalogue";

const ACTOR = { adminId: "test-admin", adminEmail: "ops@example.test", correlationId: null };
const q = (o: Partial<CatalogueQuery> = {}): CatalogueQuery => ({ sort: "featured", page: 1, ...o });

let t: TestDatabase;
let data: CatalogueData;
let mem: CatalogueRepository;
let repo: CatalogueRepository;

before(async () => {
  t = await startTestDatabase();
  data = loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!;
  await seedReferenceCatalogue(t.db, planCatalogueSync(data));
  mem = createInMemoryRepository(data);
  repo = createStorefrontRepository(t.db);
});
after(async () => {
  setCatalogueRepository(null);
  await t.stop();
});

const sig = (v: ProductView) => ({
  id: v.id, slug: v.slug, name: v.name, familyId: v.familyId, variantLabel: v.variantLabel, publisher: v.publisher, category: v.category, subcategory: v.subcategory,
  kind: v.kind, edition: v.edition, architecture: v.architecture, licenceType: v.licenceType, termMonths: v.termMonths, devices: v.devices, users: v.users, region: v.region,
  platforms: v.platforms, priceCents: v.priceCents, listPriceCents: v.listPriceCents, priceBasis: v.priceBasis, status: v.availability.status, family: v.family?.count ?? null, featured: v.featured, description: v.description,
});

// ---------- the database and the reference implementation agree ----------

const QUERIES: Partial<CatalogueQuery>[] = [
  {}, { category: "windows" }, { category: "windows", subcategory: "windows-11" }, { category: "windows", subcategory: "windows-7" }, { category: "operating-systems" },
  { subcategory: "windows-client" }, { publisher: "microsoft" }, { publisher: "nope" }, { category: "nope" }, { platform: "Linux" }, { platform: "Amiga" },
  { category: "windows", edition: "Pro" }, { category: "windows", edition: "Nope" }, { category: "windows", architecture: "64-bit" }, { category: "windows", architecture: "32-bit / 64-bit" },
  { category: "windows", availability: "reference" }, { category: "windows", availability: "orderable" }, { type: "perpetual" }, { type: "subscription" }, { region: "EU" },
  { q: "Windows 11" }, { q: "pro windows 11" }, { q: "windows 10 home" }, { q: "McAfee" }, { q: "Photoshop" }, { q: "IntelliJ" }, { q: "database" }, { q: "no-such-software" }, { q: "100%_" }, { q: "o'brien" },
  { q: "windows", category: "windows", sort: "relevance" },
  ...(["name-asc", "brand-asc", "price-asc", "price-desc", "availability", "featured"] as const).flatMap((sort) => [{ sort }, { category: "windows", sort }]),
  { page: 2 }, { page: 99 }, { category: "windows", page: 3 },
];

test("every list/search/filter/sort shape agrees with the reference implementation", async () => {
  for (const o of QUERIES) {
    const a = await repo.queryProducts(q(o));
    const b = await mem.queryProducts(q(o));
    const label = JSON.stringify(o);
    assert.deepEqual([a.total, a.page, a.pageCount, a.pageSize], [b.total, b.page, b.pageCount, b.pageSize], `paging ${label}`);
    assert.deepEqual(a.query, b.query, `applied query ${label}`);
    const full = a.total <= a.pageSize; // the whole result is on one page: the SET of items must match exactly
    if (full) assert.deepEqual(a.items.map((v) => v.id).sort(), b.items.map((v) => v.id).sort(), `items ${label}`);
    else assert.equal(a.items.length, b.items.length, `page size ${label}`);
    const byId = new Map(b.items.map((v) => [v.id, v]));
    for (const v of a.items) if (byId.has(v.id)) assert.deepEqual(sig(v), sig(byId.get(v.id)!), `${label} ${v.id}`);
    // Orders with no ties are exact; the rest are checked below on the keys they sort by.
    if (o.sort === "name-asc") assert.deepEqual(a.items.map((v) => v.id), b.items.map((v) => v.id), `order ${label}`);
    // Ties are broken differently (file order vs name), so a PARTIAL page is compared on its sort key, not on ids.
    const key: Record<string, (v: ProductView) => unknown> = { "price-asc": (v) => v.priceCents, "price-desc": (v) => v.priceCents, availability: (v) => v.availability.status };
    if (o.sort && key[o.sort]) assert.deepEqual(a.items.map(key[o.sort]), b.items.map(key[o.sort]), `sort key ${label}`);
    if (o.sort === "brand-asc") assert.deepEqual(a.items.map((v) => [v.publisher.name, v.name]), b.items.map((v) => [v.publisher.name, v.name]), `order ${label}`);
  }
});

test("search ranks identity matches first, in the database as in the reference", async () => {
  assert.match((await repo.queryProducts(q({ q: "McAfee" }))).items[0].name, /McAfee/); // two equal matches: either may lead
  for (const term of ["Windows 10 Home", "Windows 11 Pro", "Ultimate"]) {
    const a = (await repo.queryProducts(q({ q: term }))).items[0];
    const b = (await mem.queryProducts(q({ q: term }))).items[0];
    assert.equal(a.id, b.id, term);
  }
  assert.equal((await repo.queryProducts(q({ q: "pro windows 11" }))).items[0].name, "Windows 11 Pro");
});

test("facets, directories and counts agree, and facets are scoped to the category", async () => {
  for (const scope of [undefined, { category: "windows" }, { category: "productivity" }]) {
    const a = await repo.getFilterFacets(scope);
    const b = await mem.getFilterFacets(scope);
    assert.deepEqual({ ...a, publishers: a.publishers.map((p) => p.slug) }, { ...b, publishers: b.publishers.map((p) => p.slug) }, JSON.stringify(scope));
  }
  assert.deepEqual(await repo.getCategoryEntries(), await mem.getCategoryEntries());
  assert.deepEqual(await repo.getCategoryDetail("windows"), await mem.getCategoryDetail("windows"));
  assert.deepEqual(await repo.getCategoryDetail("operating-systems"), await mem.getCategoryDetail("operating-systems"));
  assert.equal(await repo.getCategoryDetail("nope"), null);
  assert.deepEqual(await repo.getPublisherEntries(), await mem.getPublisherEntries());
  assert.equal(await repo.getTotalCount(), await mem.getTotalCount());
  assert.deepEqual(await repo.getLicenceTypeCounts(), await mem.getLicenceTypeCounts());
  assert.deepEqual((await repo.getCategoryDetail("windows"))!.subcategories.map((s) => s.slug), ["windows-11", "windows-10", "windows-8", "windows-7"]); // stored order, not alphabetical
});

test("product pages agree: fields, family variants, relations, requirements, aliases and redirects", async () => {
  for (const p of data.products) {
    const a = (await repo.resolveSlug(p.slug))!;
    const b = (await mem.resolveSlug(p.slug))!;
    assert.ok(a, p.slug);
    assert.equal(a.redirectTo, null);
    const x = a.product, y = b.product;
    assert.deepEqual(sig(x), sig(y), p.slug);
    assert.deepEqual([x.shortDescription, x.activation, x.architecture, x.regionNote, x.features, x.included, x.requirements, x.vatClass, x.gallery], [y.shortDescription, y.activation, y.architecture, y.regionNote, y.features, y.included, y.requirements, y.vatClass, y.gallery], `content ${p.slug}`);
    assert.deepEqual(x.variants.map((v) => v.slug), y.variants.map((v) => v.slug), `variants ${p.slug}`);
    for (const kind of ["related", "recommended", "bundles", "upgrades"] as const) assert.deepEqual(x.relations[kind].map((v) => v.id), y.relations[kind].map((v) => v.id), `${p.slug} ${kind}`);
    assert.deepEqual(x.suggestions, { similar: [], samePublisher: [] }); // only orderable products are suggested
  }
  assert.equal(await repo.resolveSlug("not-a-product"), null);
  // an alias redirects to the current slug
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "ms-windows-10-pro" } });
  await t.db.productSlugAlias.create({ data: { slug: "windows-10-professional", variantId: v.id } });
  const hit = (await repo.resolveSlug("windows-10-professional"))!;
  assert.deepEqual([hit.redirectTo, hit.product.id], ["windows-10-pro", "ms-windows-10-pro"]);
  assert.equal((await repo.getProductsBySlugs(["windows-10-professional", "windows-11-pro", "zzz"]))["windows-10-professional"].slug, "windows-10-pro");
  await t.db.productSlugAlias.delete({ where: { slug: "windows-10-professional" } });
});

test("ids and slugs lookups keep request order, drop duplicates and unknowns", async () => {
  const ids = ["ms-windows-7-pro", "nope", "ms-windows-11-pro", "ms-windows-7-pro"];
  assert.deepEqual((await repo.getProductsByIds(ids)).map((v) => v.id), ["ms-windows-7-pro", "ms-windows-11-pro"]);
  assert.deepEqual(await repo.getProductsByIds([]), []);
  const bySlug = await repo.getProductsBySlugs(["windows-11-pro", "windows-11-home", "zzz"]);
  assert.deepEqual(Object.keys(bySlug).sort(), ["windows-11-home", "windows-11-pro"]);
});

test("home page queries: featured, category shelves, deals, finder and showcase agree and stay bounded", async () => {
  assert.deepEqual((await repo.getFeatured(7)).map((v) => v.id).sort(), (await mem.getFeatured(7)).map((v) => v.id).sort());
  assert.deepEqual((await repo.getTopByCategory("windows", 4)).length, 4);
  assert.deepEqual(await repo.getDeals(6), []);
  assert.ok((await repo.getFinderPool(4)).length <= 4 * 40);
  assert.ok((await repo.getShowcase(5, 8)).length > 0);
  assert.ok((await repo.getStaticSlugs(100)).length === 54);
});

// ---------- the seed ----------

test("Windows is fully persisted: counts, identity, attributes, requirements, provenance and relations", async () => {
  const windows = data.products.filter((p) => p.category === "windows");
  const rows = await t.db.productVariant.findMany({ where: { family: { category: { slug: "windows" } } }, include: { family: true } });
  assert.equal(rows.length, 18);
  assert.equal(new Set(rows.map((r) => r.familyId)).size, 17);
  assert.equal(await t.db.productVariant.count(), 54);
  assert.equal(await t.db.productFamily.count(), 49);
  assert.deepEqual([await t.db.publisher.count(), await t.db.category.count(), await t.db.subcategory.count()], [4, 6, 19]);
  for (const p of windows) {
    const r = rows.find((x) => x.catalogueProductId === p.id)!;
    assert.deepEqual([r.slug, r.name, r.edition, r.kind, r.architecture, r.sku, r.status, r.origin, r.availability, r.stockQuantity], [p.slug, p.name, p.edition, p.kind, p.architecture, null, "inactive", "reference", "unknown", null], p.id);
    assert.deepEqual(r.requirements, p.requirements, `requirements ${p.id}`);
    assert.deepEqual([r.features, r.included, r.platforms], [p.features, p.included, p.platforms]);
    assert.deepEqual(r.provenance, p.provenance, `provenance ${p.id}`);
    assert.equal(r.sourceUrl, p.source.url);
    assert.equal(r.family.catalogueFamilyId, p.familyId);
  }
  const expectedRelations = data.products.reduce((n, p) => n + p.relations.related.length + p.relations.recommended.length + p.relations.bundles.length + p.relations.upgrades.length, 0);
  assert.equal(await t.db.productRelation.count(), expectedRelations);
  assert.equal(await t.db.variantPrice.count(), 0);
  assert.equal(await t.db.supplier.count(), 0);
  // provenance never attributes technical requirements to the identity site
  const w7 = rows.find((r) => r.catalogueProductId === "ms-windows-7-pro")!;
  const prov = w7.provenance as Record<string, { source: string | null; url: string | null; verified: boolean }>;
  assert.match(prov.identity.url ?? "", /mrkeyshop\.com/);
  assert.match(prov.requirements.url ?? "", /microsoft\.com/);
  assert.equal(prov.commercial.source, null);
  const w81 = rows.find((r) => r.catalogueProductId === "ms-windows-8-1-pro")!;
  assert.equal((w81.provenance as Record<string, unknown>).requirements, undefined); // unverified requirements are not recorded
});

test("seeding again changes nothing; an existing row is only filled, never overwritten; commercial data is never touched", async () => {
  const plan = planCatalogueSync(data);
  const before = JSON.stringify(await t.db.productVariant.findMany({ orderBy: { catalogueProductId: "asc" } }));
  const again = await seedReferenceCatalogue(t.db, plan);
  assert.deepEqual(again, { variantsCreated: 0, variantsFilled: 0, relationsCreated: 0 });
  assert.equal(JSON.stringify(await t.db.productVariant.findMany({ orderBy: { catalogueProductId: "asc" } })), before);

  // An administrator edit survives a plain re-seed ...
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "ms-windows-7-ultimate" } });
  await updateProduct(t.db, ACTOR, v.id, { name: "Windows 7 Ultimate (edited)" }, { canApprove: true });
  await seedReferenceCatalogue(t.db, plan);
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).name, "Windows 7 Ultimate (edited)");
  // ... and an emptied field is filled back from the catalogue, without touching the edited one.
  await t.db.productVariant.update({ where: { id: v.id }, data: { architecture: null, features: [] } });
  const filled = await seedReferenceCatalogue(t.db, plan);
  assert.equal(filled.variantsFilled, 1);
  const after = await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } });
  assert.deepEqual([after.architecture, after.features.length > 0, after.name], ["32-bit / 64-bit", true, "Windows 7 Ultimate (edited)"]);
  // refresh restores reference content, but not for a commercial record
  const pro = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "ms-windows-11-pro" } });
  await t.db.productVariant.update({ where: { id: pro.id }, data: { origin: "commercial", status: "active", availability: "in_stock", sku: "LH-TEST-1", name: "Commercial name" } });
  await seedReferenceCatalogue(t.db, plan, { refresh: true });
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).name, "Windows 7 Ultimate");
  const kept = await t.db.productVariant.findUniqueOrThrow({ where: { id: pro.id } });
  assert.deepEqual([kept.name, kept.sku, kept.origin, kept.status, kept.availability], ["Commercial name", "LH-TEST-1", "commercial", "active", "in_stock"]);
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).slug, "windows-7-ultimate"); // slugs are never rewritten
  await t.db.productVariant.update({ where: { id: pro.id }, data: { origin: "reference", status: "inactive", availability: "unknown", sku: null, name: "Windows 11 Pro" } });
});

// ---------- administrator -> database -> storefront ----------

test("a change made through the admin data path is visible on the storefront immediately, and restoring it restores the page", async () => {
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "ms-windows-10-home" }, include: { family: { include: { subcategory: true } } } });
  const original = v.name;

  await updateProduct(t.db, ACTOR, v.id, { name: "Windows 10 Home (admin test)", shortDescription: "Changed in the admin" }, { canApprove: true });
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).name, "Windows 10 Home (admin test)"); // committed to PostgreSQL
  assert.equal((await repo.resolveSlug("windows-10-home"))!.product.name, "Windows 10 Home (admin test)"); // read back by the storefront
  assert.ok((await repo.queryProducts(q({ category: "windows", q: "admin test" }))).items.some((x) => x.id === "ms-windows-10-home"));
  assert.equal((await mem.resolveSlug("windows-10-home"))!.product.name, original); // the JSON copy is stale by design: it is not read at runtime

  // a category/subcategory change on the family moves the product between listings
  const toWindows8 = await t.db.subcategory.findFirstOrThrow({ where: { slug: "windows-8", category: { slug: "windows" } } });
  const fromSub = v.family.subcategoryId;
  await updateFamily(t.db, ACTOR, v.familyId, { subcategoryId: toWindows8.id });
  assert.ok((await repo.queryProducts(q({ category: "windows", subcategory: "windows-8" }))).items.some((x) => x.id === "ms-windows-10-home"));
  assert.equal((await repo.queryProducts(q({ category: "windows", subcategory: "windows-10" }))).items.some((x) => x.id === "ms-windows-10-home"), false);
  assert.equal((await repo.getCategoryDetail("windows"))!.subcategories.find((s) => s.slug === "windows-8")!.familyCount, 2);
  assert.equal((await repo.resolveSlug("windows-10-home"))!.product.subcategory!.slug, "windows-8");
  await updateFamily(t.db, ACTOR, v.familyId, { subcategoryId: fromSub });

  // withdrawing a product (draft) removes it from every storefront read
  await updateProduct(t.db, ACTOR, v.id, { status: "draft" }, { canApprove: true });
  assert.equal(await repo.resolveSlug("windows-10-home"), null);
  assert.equal((await repo.queryProducts(q({ category: "windows" }))).items.some((x) => x.id === "ms-windows-10-home"), false);
  assert.deepEqual(await repo.getProductsByIds(["ms-windows-10-home"]), []);
  assert.equal((await repo.getCategoryDetail("windows"))!.familyCount, 16);
  await updateProduct(t.db, ACTOR, v.id, { status: "inactive" }, { canApprove: true });

  await updateProduct(t.db, ACTOR, v.id, { name: original, shortDescription: v.shortDescription }, { canApprove: true });
  assert.deepEqual(sig((await repo.resolveSlug("windows-10-home"))!.product), sig((await mem.resolveSlug("windows-10-home"))!.product));
  assert.equal((await repo.getCategoryDetail("windows"))!.familyCount, 17);
});

test("a publisher reference price set by an administrator is shown as a reference, never as an offer", async () => {
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "ms-windows-7-pro" } });
  await setProductPrice(t.db, ACTOR, v.id, { currency: "EUR", referencePriceCents: 19_900, sellingPriceCents: null, listPriceCents: null, taxInclusive: false }, new Date());
  const view = (await repo.resolveSlug("windows-7-pro"))!.product;
  assert.deepEqual([view.priceCents, view.priceBasis, view.availability.status, isOrderable(view)], [19_900, "publisher-reference", "unknown", false]);
  // a reference price does not sort as a selling price
  const asc = (await repo.queryProducts(q({ category: "windows", sort: "price-asc" }))).items;
  assert.equal(asc.every((x) => x.priceBasis !== "licensehub"), true);
  await setProductPrice(t.db, ACTOR, v.id, { currency: "EUR", referencePriceCents: null, sellingPriceCents: null, listPriceCents: null, taxInclusive: false }, new Date());
  assert.equal((await repo.resolveSlug("windows-7-pro"))!.product.priceCents, null);
});

// ---------- reference vs commercial ----------

test("only a priced, in-stock, supplier-authorised commercial product is orderable; everything else reads 'not yet available'", async () => {
  await createVariant(t.db, { key: "live", priceCents: 4_900, name: "Live Product" });
  await createVariant(t.db, { key: "nosupplier", priceCents: 4_900, supplier: "none" });
  await createVariant(t.db, { key: "unagreed", priceCents: 4_900, supplier: "unconfirmed" });
  const refbasis = await createVariant(t.db, { key: "refbasis", priceCents: null });
  await t.db.variantPrice.create({ data: { variantId: refbasis.id, currency: "EUR", referencePriceCents: 4_900 } }); // a publisher price only: the database forbids a publisher-basis selling price
  await createVariant(t.db, { key: "unpriced", priceCents: null });
  await createVariant(t.db, { key: "oos", priceCents: 4_900, availability: "out_of_stock" });
  await createVariant(t.db, { key: "refrecord", priceCents: 4_900, origin: "reference", status: "inactive" });
  const status = async (key: string) => (await repo.resolveSlug(`test-${key}`))!.product;
  const live = await status("live");
  assert.deepEqual([live.availability.status, live.priceCents, live.priceBasis, isOrderable(live)], ["in-stock", 4_900, "licensehub", true]);
  for (const key of ["nosupplier", "unagreed", "refbasis", "unpriced", "refrecord"]) {
    const p = await status(key);
    assert.equal(isOrderable(p), false, key);
    assert.equal(p.availability.status, "unknown", key);
  }
  assert.equal((await status("oos")).availability.status, "out-of-stock");
  // the list agrees, and orderable products sort first by price and by availability
  const asc = (await repo.queryProducts(q({ sort: "price-asc" }))).items;
  assert.equal(asc[0].id, "test-live");
  assert.equal((await repo.queryProducts(q({ sort: "availability" }))).items[0].id, "test-live");
  assert.deepEqual((await repo.queryProducts(q({ availability: "orderable" }))).items.map((x) => x.id), ["test-live"]);
  assert.ok((await repo.queryProducts(q({ availability: "reference" }))).items.every((x) => !isOrderable(x)));
  assert.deepEqual((await repo.getDeals(5)), []);
  // a genuine reduction appears under Deals
  const live2 = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "test-live" } });
  await t.db.variantPrice.update({ where: { variantId_currency: { variantId: live2.id, currency: "EUR" } }, data: { listPriceCents: 6_900 } });
  assert.deepEqual((await repo.getDeals(5)).map((x) => x.id), ["test-live"]);
  // licence keys: stock follows the keys, so a product with no sellable key is not orderable (the only key is unusable; a
  // "sold" key would need a real order line, which the database now insists on)
  const key = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "test-live" } });
  await t.db.licenceInventory.create({ data: { variantId: key.id, keyCiphertext: "x", keyFingerprint: "fp-1", status: "invalid" } });
  const sold = (await repo.resolveSlug("test-live"))!.product;
  assert.equal(isOrderable(sold), false);
  assert.equal((await repo.queryProducts(q({ availability: "orderable" }))).total, 0);
});

// ---------- home shelf ----------

test("a shelf tab lists the products its rule names, one card per variant, and follows admin changes", async () => {
  const ids = async (r: CatalogueRepository, spec: Parameters<CatalogueRepository["getShelf"]>[0], limit = 100) => (await r.getShelf(spec, limit)).map((p) => p.id);
  const sorted = (xs: string[]) => [...xs].sort();
  const specs = [
    { any: [{ category: "operating-systems" }, { category: "windows" }], order: "curated" },
    { any: [{ publisher: "microsoft", category: "productivity" }], order: "curated" },
    { any: [{ publisher: "autodesk" }], order: "curated" },
    { any: [{ category: "antivirus" }, { category: "security" }], order: "curated" },
    { any: [{ category: "server" }, { subcategory: "windows-server" }], order: "curated" },
    { any: [{}], order: "curated" },
    { bestSeller: true, order: "curated" },
    { order: "newest" },
  ] as const;
  // the database and the in-memory reference agree on membership (order inside a tab may differ by collation; earlier tests leave extra rows, so only the rule-based tabs are compared)
  for (const spec of specs.filter((s) => "any" in s)) assert.deepEqual(sorted(await ids(repo, spec)), sorted(await ids(mem, spec)), JSON.stringify(spec));
  assert.deepEqual(await ids(repo, { any: [{ category: "antivirus" }], order: "curated" }), []);
  assert.deepEqual(await ids(repo, { any: [{}], order: "curated" }), []);
  // variants are not collapsed into a family card
  const autodesk = await repo.getShelf({ any: [{ publisher: "autodesk" }], order: "curated" }, 100);
  assert.ok(autodesk.length > 1 && autodesk.every((p) => p.family === null));

  // nothing is a best seller until an administrator says so
  assert.deepEqual(await ids(repo, { bestSeller: true, order: "curated" }), []);
  const target = await t.db.productVariant.findFirstOrThrow({ where: { catalogueProductId: autodesk[0].id } });
  await updateProduct(t.db, ACTOR, target.id, { bestSeller: true }, { canApprove: false });
  assert.deepEqual(await ids(repo, { bestSeller: true, order: "curated" }), [autodesk[0].id]);
  await updateProduct(t.db, ACTOR, target.id, { bestSeller: false }, { canApprove: false });
  assert.deepEqual(await ids(repo, { bestSeller: true, order: "curated" }), []);

  // the most recently added product comes first
  const other = await t.db.productVariant.findFirstOrThrow({ where: { catalogueProductId: autodesk[1].id } });
  await t.db.productVariant.update({ where: { id: other.id }, data: { createdAt: new Date("2030-01-01T00:00:00Z") } });
  assert.equal((await repo.getShelf({ order: "newest" }, 3))[0].id, autodesk[1].id);
  assert.equal((await repo.getShelf({ order: "newest" }, 3)).length, 3);
});

// ---------- performance ----------

async function countQueries<T>(fn: (client: CatalogueRepository) => Promise<T>): Promise<number> {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: t.url }), log: [{ emit: "event", level: "query" }] });
  let n = 0;
  (client as unknown as { $on(e: "query", cb: () => void): void }).$on("query", () => n++);
  try {
    await fn(createStorefrontRepository(client));
  } finally {
    await client.$disconnect();
  }
  return n;
}

test("queries per page are constant: no N+1 and nothing grows with the size of the catalogue", async (tc) => {
  const measure = async () => ({
    list: await countQueries((r) => r.queryProducts(q({ category: "windows" }))),
    search: await countQueries((r) => r.queryProducts(q({ q: "windows 11 pro", sort: "price-asc" }))),
    detail: await countQueries((r) => r.resolveSlug("windows-11-pro")),
    home: await countQueries(async (r) => { await Promise.all([r.getCategoryEntries(), r.getPublisherEntries(), r.getFeatured(7), r.getTotalCount(), r.getDeals(4)]); }),
    nav: await countQueries((r) => r.getProductsBySlugs(PRIMARY_NAVIGATION.flatMap((n) => n.sections.flatMap((s) => s.items.map((i) => i.slug ?? "")).filter(Boolean)))),
  });
  const small = await measure();
  for (let i = 0; i < 40; i++) await createVariant(t.db, { key: `bulk-${i}`, priceCents: 1_000 + i });
  const large = await measure();
  tc.diagnostic(`queries per request at 54 and at 94 products: ${JSON.stringify(small)} / ${JSON.stringify(large)}`);
  assert.deepEqual(large, small, "query counts do not change when the catalogue grows");
  assert.ok(small.list <= 6 && small.search <= 6 && small.detail <= 16 && small.nav <= 3 && small.home <= 12, JSON.stringify(small));
  // a page is bounded: the largest catalogue still returns one page of 24 cards
  const page1 = await repo.queryProducts(q());
  assert.equal(page1.items.length, 24);
  assert.ok(page1.pageCount >= 3);
  const seen = new Set<string>();
  for (let p = 1; p <= page1.pageCount; p++) for (const x of (await repo.queryProducts(q({ sort: "name-asc", page: p }))).items) { assert.ok(!seen.has(x.id)); seen.add(x.id); }
  assert.equal(seen.size, page1.total);
});

test("navigation resolves from the database in one batch, with neutral promo and no invented commerce", async () => {
  setCatalogueRepository(repo);
  try {
    const n = await countQueries(async (r) => { setCatalogueRepository(r); await buildNavMenus(); });
    assert.ok(n <= 3, `navigation used ${n} queries`);
    setCatalogueRepository(repo);
    const menus = await buildNavMenus();
    const win = menus.find((m) => m.id === "windows")!;
    assert.ok(win.sections[0].links.every((l) => l.listed && l.href.startsWith("/products/windows-")));
    assert.deepEqual(win.promo && [win.promo.title, win.promo.priceCents, win.promo.purchasable], ["Windows 11 Pro", null, false]);
    // an administrator renaming the promo product changes the menu
    const v = await t.db.productVariant.findUniqueOrThrow({ where: { catalogueProductId: "ms-windows-11-pro" } });
    await updateProduct(t.db, ACTOR, v.id, { name: "Windows 11 Pro (menu test)" }, { canApprove: true });
    assert.equal((await buildNavMenus()).find((m) => m.id === "windows")!.promo!.title, "Windows 11 Pro (menu test)");
    await updateProduct(t.db, ACTOR, v.id, { name: "Windows 11 Pro" }, { canApprove: true });
  } finally {
    setCatalogueRepository(null);
  }
});

// ---------- admin -> storefront lifecycle, and nothing secret on the way ----------

test("a product created in the admin follows its status: draft hidden, active listed, repriced live, archived gone", async () => {
  const [pub, cat] = await Promise.all([t.db.publisher.findUniqueOrThrow({ where: { slug: "microsoft" } }), t.db.category.findUniqueOrThrow({ where: { slug: "windows" } })]);
  const created = await createProduct(t.db, ACTOR, {
    name: "Lifecycle Suite", slug: "lifecycle-suite", publisherId: pub.id, categoryId: cat.id, subcategoryId: null, variantLabel: "1 device",
    shortDescription: "Created in the admin", description: null, platforms: ["Windows"], licenceType: "perpetual", termMonths: null, region: "EU",
  });
  const inList = async (query: Partial<CatalogueQuery> = {}) => (await repo.queryProducts(q({ q: "lifecycle suite", ...query }))).items.some((x) => x.slug === "lifecycle-suite");

  // draft: invisible to every storefront read, while the admin sees it
  assert.equal(await repo.resolveSlug("lifecycle-suite"), null);
  assert.equal(await inList(), false);
  assert.deepEqual(await repo.getProductsBySlugs(["lifecycle-suite"]), {});
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: created.id } })).status, "draft");

  // active: listed and filterable by publisher, category and region, but not orderable (no price, no supplier)
  await updateProduct(t.db, ACTOR, created.id, { status: "active" }, { canApprove: true });
  const live = (await repo.resolveSlug("lifecycle-suite"))!.product;
  assert.equal(isOrderable(live), false);
  assert.equal(live.priceCents, null);
  for (const f of [{}, { publisher: "microsoft" }, { category: "windows" }, { region: "EU" }, { type: "perpetual" }] as Partial<CatalogueQuery>[]) assert.equal(await inList(f), true, JSON.stringify(f));
  assert.equal(await inList({ publisher: "adobe" }), false);
  assert.equal(await inList({ region: "US" }), false);

  // priced + authorised supplier + in stock: orderable, and a later price edit shows at once
  await setProductPrice(t.db, ACTOR, created.id, { currency: "EUR", referencePriceCents: null, sellingPriceCents: 4_900, listPriceCents: null, taxInclusive: false }, new Date());
  const supplier = await t.db.supplier.create({ data: { slug: "lifecycle-supplier", name: "Lifecycle Supplier", type: "distributor", agreementConfirmed: true, active: true } });
  await t.db.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku: "LIFECYCLE-1", variantId: created.id, mappingStatus: "mapped" } });
  await setProductAvailability(t.db, ACTOR, created.id, "in_stock");
  const orderable = (await repo.resolveSlug("lifecycle-suite"))!.product;
  assert.deepEqual([orderable.priceCents, orderable.priceBasis, isOrderable(orderable)], [4_900, "licensehub", true]);
  assert.equal((await repo.queryProducts(q({ availability: "orderable" }))).items.some((x) => x.slug === "lifecycle-suite"), true);
  await setProductPrice(t.db, ACTOR, created.id, { currency: "EUR", referencePriceCents: null, sellingPriceCents: 3_900, listPriceCents: 5_900, taxInclusive: false }, new Date());
  assert.equal((await repo.resolveSlug("lifecycle-suite"))!.product.priceCents, 3_900);
  assert.equal((await repo.getDeals(20)).some((x) => x.slug === "lifecycle-suite"), true);

  // archived (discontinued): no longer an active product anywhere
  await updateProduct(t.db, ACTOR, created.id, { status: "discontinued" }, { canApprove: true });
  assert.equal(await repo.resolveSlug("lifecycle-suite"), null);
  assert.equal(await inList(), false);
  assert.equal((await repo.queryProducts(q({ availability: "orderable" }))).items.some((x) => x.slug === "lifecycle-suite"), false);
  assert.equal((await repo.getDeals(20)).some((x) => x.slug === "lifecycle-suite"), false);
  assert.deepEqual(await repo.getProductsByIds(["lifecycle-suite", created.id]), []);
});

test("the storefront never carries licence key material: not in a card, a page, a shelf or a search", async () => {
  const v = await createVariant(t.db, { key: "leakcheck", priceCents: 1_900, name: "Leak Check" });
  const CIPHER = "CIPHERTEXT-SENTINEL-9f3a", FP = "FINGERPRINT-SENTINEL-77c1";
  await t.db.licenceInventory.create({ data: { variantId: v.id, keyCiphertext: CIPHER, keyFingerprint: FP, status: "available" } });
  await t.db.licenceInventory.create({ data: { variantId: v.id, keyCiphertext: CIPHER + "-2", keyFingerprint: FP + "-2", status: "invalid" } });
  const everything = JSON.stringify([
    await repo.resolveSlug("test-leakcheck"),
    await repo.queryProducts(q({ q: "leak check" })),
    await repo.getProductsByIds([v.publicId]),
    await repo.getProductsBySlugs(["test-leakcheck"]),
    await repo.getFeatured(50), await repo.getShowcase(5, 8), await repo.getFinderPool(4), await repo.getDeals(20),
  ]);
  assert.ok(everything.includes("Leak Check")); // the product itself was returned...
  assert.equal(/SENTINEL|keyCiphertext|keyFingerprint|ciphertext|fingerprint/i.test(everything), false); // ...without any key material
});

test("on the running site the integration-test fixtures are invisible everywhere: products, categories, publishers, filters, counts and slug checks", async () => {
  const v = await createVariant(t.db, { key: "hidden", priceCents: 1_900, name: "Hidden Fixture" });
  const realCategories = (await repo.getCategoryEntries()).filter((c) => c.slug !== "test-category").map((c) => [c.slug, c.productCount]);
  setHideTestFixtures(true);
  try {
    const slugs = (xs: { slug: string }[]) => xs.map((x) => x.slug);
    assert.equal((await repo.queryProducts(q({ q: "hidden fixture" }))).total, 0);
    assert.equal(await repo.resolveSlug("test-hidden"), null);
    assert.deepEqual(await repo.getProductsByIds([v.publicId]), []);
    assert.deepEqual(await repo.getProductsBySlugs(["test-hidden"]), {});
    assert.equal(await productSlugExists(t.db, "test-hidden"), false);
    assert.equal(slugs(await repo.getCategoryEntries()).includes("test-category"), false);
    assert.equal(slugs(await repo.getPublisherEntries()).includes("test-publisher"), false);
    assert.equal(await repo.getCategoryDetail("test-category"), null);
    const facets = await repo.getFilterFacets();
    assert.equal(slugs(facets.publishers).includes("test-publisher"), false);
    assert.equal(facets.subcategories.some((s) => s.category === "test-category"), false);
    // a hidden category or publisher in the URL is dropped like any unknown one; it never filters to the fixture
    const hidden = await repo.queryProducts(q({ category: "test-category", publisher: "test-publisher" }));
    assert.deepEqual([hidden.query.category, hidden.query.publisher], [undefined, undefined]);
    assert.equal(hidden.items.some((x) => x.slug.startsWith("test-")), false);
    // every real category and its count is untouched
    assert.deepEqual((await repo.getCategoryEntries()).map((c) => [c.slug, c.productCount]), realCategories);
  } finally {
    setHideTestFixtures(null);
  }
  // with the switch off (as under node --test) the same fixture is readable, so the other tests can use it
  assert.ok(await repo.resolveSlug("test-hidden"));
  assert.equal(await productSlugExists(t.db, "test-hidden"), true);
});
