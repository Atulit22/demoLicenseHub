// Tests for the catalogue data-access layer. Products built here are SYNTHETIC test data used only to
// exercise pagination, lookups and aliases; the sample-compatibility tests use the real temporary samples.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSampleCatalogue } from "@/data/sample-adapter";
import { filterProducts } from "@/lib/filterProducts";
import { availabilityFromQuantity, canPurchase, describeTerm, describeUsage, licenceTypeLabel, regionLabel } from "@/lib/format";
import { GET } from "@/app/api/catalogue/lookup/route";
import { NO_RELATIONS, type CatalogueData, type CatalogueQuery, type Product } from "@/types/catalogue";
import { PAGE_SIZE, pageWindow, paginate } from "./pagination";
import { parsePage, parseQuery, queryToSearch } from "./query";
import { loadApprovedCatalogue } from "./approved";
import { assertConsistent, createInMemoryRepository } from "./repository";
import { setCatalogueRepository } from "./source";
import { flattenRequirements, renderableImage } from "./views";

// ---------- synthetic data ----------

const PUBLISHERS = ["pub-a", "pub-b", "pub-c"].map((slug) => ({ slug, name: slug.toUpperCase(), description: "" }));
const CATEGORIES = [
  { slug: "cat-1", name: "Cat 1", description: "", subcategories: [{ slug: "sub-1", name: "Sub 1" }] },
  { slug: "cat-2", name: "Cat 2", description: "" },
  { slug: "cat-3", name: "Cat 3", description: "" },
];

function product(i: number, o: Partial<Product> = {}): Product {
  return {
    id: `p${i}`, familyId: `p${i}`, slug: `product-${String(i).padStart(3, "0")}`, slugAliases: [], sku: null,
    name: `Synthetic ${String(i).padStart(3, "0")}`, variantLabel: null,
    publisher: PUBLISHERS[i % 3].slug, category: CATEGORIES[i % 3].slug, subcategory: null,
    platforms: [], architecture: null, edition: null, kind: "licence", provenance: {}, shortDescription: null, description: `Synthetic description ${i}`,
    features: [], included: [], requirements: { general: [], minimum: [], recommended: [] }, activation: null,
    licenceType: i % 2 ? "subscription" : "perpetual", termMonths: i % 2 ? 12 : null, region: (["EU", "UK", "WW"] as const)[i % 3],
    regionNote: null, devices: 1, users: 1, priceCents: 1000 + i * 10, priceBasis: "licensehub", listPriceCents: null, grossPriceCents: null, vatClass: "unknown", currency: "EUR",
    availability: { status: "in-stock", quantity: null, text: null, delivery: null }, images: [], relations: NO_RELATIONS, featured: i % 10 === 0, badges: [],
    source: { name: "TEST", id: null, url: null, importedAt: null },
    ...o,
  };
}
const dataOf = (products: Product[]): CatalogueData => ({ products, publishers: PUBLISHERS, categories: CATEGORIES });
const many = (n: number) => Array.from({ length: n }, (_, i) => product(i + 1));
const q = (o: Partial<CatalogueQuery> = {}): CatalogueQuery => ({ sort: "featured", page: 1, ...o });

// ---------- pagination ----------

test("paginate splits, clamps and reports the page range", () => {
  const items = Array.from({ length: 60 }, (_, i) => i);
  const p1 = paginate(items, 1);
  assert.equal(p1.items.length, PAGE_SIZE);
  assert.equal(p1.pageCount, 3);
  assert.deepEqual(paginate(items, 3).items, items.slice(48));
  assert.equal(paginate(items, 99).page, 3); // past the end -> last page
  assert.equal(paginate(items, 0).page, 1);
  assert.equal(paginate(items, Number.NaN).page, 1);
  assert.deepEqual(paginate([], 5), { items: [], total: 0, page: 1, pageSize: PAGE_SIZE, pageCount: 1 });
  assert.equal(PAGE_SIZE % 2 === 0 && PAGE_SIZE % 3 === 0 && PAGE_SIZE % 4 === 0, true); // fills 2/3/4-column grids
});

test("pageWindow keeps first, last and the neighbours of the current page", () => {
  assert.deepEqual(pageWindow(1, 3), [1, 2, 3]);
  assert.deepEqual(pageWindow(5, 10), [1, null, 4, 5, 6, null, 10]);
  assert.deepEqual(pageWindow(2, 10), [1, 2, 3, null, 10]);
  assert.deepEqual(pageWindow(1, 1), [1]);
});

test("page number parsing and URL building preserve filters, search and sort", () => {
  assert.deepEqual(["2", "0", "-1", "abc", "1.5", undefined, "007"].map((v) => parsePage(v)), [2, 1, 1, 1, 1, 1, 7]);
  const query = parseQuery({ q: " suite ", publisher: "Pub-A", category: "cat-1", subcategory: "Sub-1", platform: "Windows", region: "eu", type: "PERPETUAL", sort: "price-asc", page: "3" });
  assert.deepEqual(query, { q: "suite", publisher: "pub-a", category: "cat-1", subcategory: "sub-1", platform: "Windows", edition: undefined, architecture: undefined, availability: undefined, region: "EU", type: "perpetual", sort: "price-asc", page: 3 });
  assert.equal(queryToSearch(query, { page: 4 }), "?q=suite&publisher=pub-a&category=cat-1&subcategory=sub-1&platform=Windows&region=EU&type=perpetual&sort=price-asc&page=4");
  assert.equal(queryToSearch(query, { page: 1 }), "?q=suite&publisher=pub-a&category=cat-1&subcategory=sub-1&platform=Windows&region=EU&type=perpetual&sort=price-asc");
  assert.equal(queryToSearch(q(), { page: 1 }), "");
  // round trip: what we link to parses back to the same query
  const href = queryToSearch(query, { page: 2 });
  assert.deepEqual(parseQuery(Object.fromEntries(new URLSearchParams(href))), { ...query, page: 2 });
});

test("queryProducts pages through the catalogue with stable order and no overlap", async () => {
  const repo = createInMemoryRepository(dataOf(many(60)));
  const pages = await Promise.all([1, 2, 3].map((page) => repo.queryProducts(q({ page, sort: "price-asc" }))));
  assert.deepEqual(pages.map((p) => p.items.length), [24, 24, 12]);
  assert.ok(pages.every((p) => p.total === 60 && p.pageCount === 3));
  const all = pages.flatMap((p) => p.items);
  assert.equal(new Set(all.map((p) => p.id)).size, 60);
  assert.deepEqual(all.map((p) => p.priceCents), [...all.map((p) => p.priceCents)].sort((a, b) => a! - b!));
  const beyond = await repo.queryProducts(q({ page: 99 }));
  assert.equal(beyond.page, 3);
  assert.equal(beyond.query.page, 3); // the applied query is clamped too, so links are valid
});

test("filters, search and sort apply before paging and survive a page change", async () => {
  const repo = createInMemoryRepository(dataOf(many(90)));
  const cat1 = await repo.queryProducts(q({ category: "cat-1" }));
  assert.equal(cat1.total, 30);
  assert.ok(cat1.items.every((p) => p.category.slug === "cat-1"));
  const page2 = await repo.queryProducts(q({ category: "cat-1", page: 2 }));
  assert.equal(page2.items.length, 6);
  assert.equal(page2.query.category, "cat-1");

  assert.equal((await repo.queryProducts(q({ publisher: "pub-b", region: "UK", type: "subscription" }))).total, 15); // i%3==1 and i odd
  assert.equal((await repo.queryProducts(q({ q: "synthetic 042" }))).total, 1);
  assert.deepEqual((await repo.queryProducts(q({ q: "no-such-thing" }))).items, []);
  const byBrand = await repo.queryProducts(q({ sort: "brand-asc" }));
  assert.equal(byBrand.items[0].publisher.name, "PUB-A");
  const featured = await repo.queryProducts(q({ sort: "featured", page: 1 }));
  assert.ok(featured.items.slice(0, 9).every((p) => p.featured)); // 90 products, every 10th featured
});

test("unknown publisher / category in the URL are ignored, not an error", async () => {
  const repo = createInMemoryRepository(dataOf(many(10)));
  const r = await repo.queryProducts(q({ publisher: "nope", category: "nope" }));
  assert.equal(r.total, 10);
  assert.equal(r.query.publisher, undefined);
  assert.equal(r.query.category, undefined);
});

test("a product with unknown licence type or region is never hidden by an empty filter and never matched by a selection", async () => {
  const repo = createInMemoryRepository(dataOf([product(1), product(2, { licenceType: null, region: null, termMonths: null, devices: null, users: null })]));
  assert.equal((await repo.queryProducts(q())).total, 2);
  assert.deepEqual((await repo.queryProducts(q({ region: "UK" }))).items.map((p) => p.id), ["p1"]);
  assert.deepEqual((await repo.queryProducts(q({ type: "subscription" }))).items.map((p) => p.id), ["p1"]);
  assert.equal((await repo.queryProducts(q({ type: "perpetual" }))).total, 0);
});

// ---------- lookups, aliases, families, relations ----------

test("getProductsByIds returns cards in request order and omits unknown ids", async () => {
  const repo = createInMemoryRepository(dataOf(many(5)));
  assert.deepEqual((await repo.getProductsByIds(["p3", "missing", "p1", "p3"])).map((p) => p.id), ["p3", "p1"]);
  assert.deepEqual(await repo.getProductsByIds([]), []);
});

test("an old slug resolves to the current product and asks for a redirect", async () => {
  const repo = createInMemoryRepository(dataOf([product(1, { slug: "new-slug", slugAliases: ["old-slug", "older-slug"] })]));
  const current = await repo.resolveSlug("new-slug");
  assert.equal(current?.redirectTo, null);
  const old = await repo.resolveSlug("old-slug");
  assert.equal(old?.redirectTo, "new-slug");
  assert.equal(old?.product.id, "p1");
  assert.equal(await repo.resolveSlug("never-existed"), null);
});

test("family members list their sibling variants, cheapest first, excluding themselves", async () => {
  const fam = [
    product(1, { familyId: "fam", slug: "fam-3", priceCents: 3000, variantLabel: "3 devices" }),
    product(2, { familyId: "fam", slug: "fam-1", priceCents: 1000, variantLabel: "1 device" }),
    product(3, { familyId: "fam", slug: "fam-5", priceCents: 5000, variantLabel: "5 devices", availability: { status: "out-of-stock", quantity: 0, text: null, delivery: null } }),
    product(4),
  ];
  const repo = createInMemoryRepository(dataOf(fam));
  const detail = (await repo.resolveSlug("fam-3"))!.product;
  assert.deepEqual(detail.variants.map((v) => v.slug), ["fam-1", "fam-5"]);
  assert.equal(detail.variants[1].availability, "out-of-stock");
  assert.deepEqual((await repo.resolveSlug("product-004"))!.product.variants, []);
});

test("relations resolve to cards; unknown ids and self references are dropped", async () => {
  const repo = createInMemoryRepository(dataOf([
    product(1, { relations: { related: ["p2", "ghost", "p1", "p2"], recommended: ["p3"], bundles: [], upgrades: ["p2"] } }),
    product(2), product(3),
  ]));
  const { relations } = (await repo.resolveSlug("product-001"))!.product;
  assert.deepEqual(relations.related.map((p) => p.id), ["p2"]);
  assert.deepEqual(relations.recommended.map((p) => p.id), ["p3"]);
  assert.deepEqual(relations.upgrades.map((p) => p.id), ["p2"]);
  assert.deepEqual(relations.bundles, []);
});

test("detail view carries product-owned content, not category boilerplate", async () => {
  const repo = createInMemoryRepository(dataOf([
    product(1, {
      shortDescription: "Short", description: "Long description", features: ["F1"], included: ["I1"], activation: "Enter the key",
      platforms: ["OS 11"], requirements: { general: ["G"], minimum: ["M"], recommended: ["R"] }, subcategory: "sub-1", category: "cat-1",
    }),
  ]));
  const d = (await repo.resolveSlug("product-001"))!.product;
  assert.equal(d.description, "Long description"); // the page shows the long text
  assert.deepEqual(d.requirements, ["G", "Minimum: M", "Recommended: R"]);
  assert.deepEqual([d.features, d.included, d.platforms, d.activation], [["F1"], ["I1"], ["OS 11"], "Enter the key"]);
  assert.deepEqual(d.subcategory, { slug: "sub-1", name: "Sub 1" });
  assert.equal((await repo.getProductsByIds(["p1"]))[0].description, "Short"); // cards use the short text
  assert.deepEqual(flattenRequirements({ general: [], minimum: [], recommended: [] }), []);
});

test("a product with no description at all is representable", async () => {
  const repo = createInMemoryRepository(dataOf([product(1, { description: null, shortDescription: null })]));
  assert.equal((await repo.resolveSlug("product-001"))!.product.description, null);
  assert.equal((await repo.queryProducts(q())).items[0].description, null);
});

// ---------- images ----------

test("only authorised, locally hosted images are ever rendered", () => {
  const img = { url: "https://example.test/a.png", localPath: "/catalogue/a.webp", alt: "Alt", role: "primary" as const, rights: "authorized" as const, rightsRef: "ref-1" };
  assert.deepEqual(renderableImage(img, "Name"), { src: "/catalogue/a.webp", alt: "Alt" });
  assert.deepEqual(renderableImage({ ...img, alt: null }, "Name"), { src: "/catalogue/a.webp", alt: "Name" });
  assert.equal(renderableImage({ ...img, rights: "unverified" }, "Name"), null); // not cleared
  assert.equal(renderableImage({ ...img, localPath: null }, "Name"), null); // a source URL is provenance, not permission
  assert.equal(renderableImage({ ...img, localPath: "https://evil.test/a.png" }, "Name"), null);
  assert.equal(renderableImage(undefined, "Name"), null);
});

test("cards expose the primary image only when it may be shown, otherwise the artwork is used", async () => {
  const ok = { url: null, localPath: "/catalogue/a.webp", alt: null, role: "primary" as const, rights: "authorized" as const, rightsRef: "r" };
  const repo = createInMemoryRepository(dataOf([product(1, { images: [ok] }), product(2, { images: [{ ...ok, rights: "unverified" }] }), product(3)]));
  const [a, b, c] = await repo.getProductsByIds(["p1", "p2", "p3"]);
  assert.deepEqual(a.image, { src: "/catalogue/a.webp", alt: "Synthetic 001" });
  assert.equal(b.image, null);
  assert.equal(c.image, null);
  assert.deepEqual((await repo.resolveSlug("product-001"))!.product.gallery, [{ src: "/catalogue/a.webp", alt: "Synthetic 001" }]);
});

// ---------- consistency ----------

test("assertConsistent rejects data the storefront cannot serve", () => {
  const ok = [product(1), product(2)];
  assert.doesNotThrow(() => assertConsistent(dataOf(ok)));
  assert.throws(() => assertConsistent(dataOf([product(1), product(1)])), /duplicated/);
  assert.throws(() => assertConsistent(dataOf([product(1, { slug: "same" }), product(2, { slug: "same" })])), /already used/);
  assert.throws(() => assertConsistent(dataOf([product(1, { slugAliases: ["product-002"] }), product(2)])), /already used/);
  assert.throws(() => assertConsistent(dataOf([product(1, { publisher: "ghost" })])), /unknown publisher/);
  assert.throws(() => assertConsistent(dataOf([product(1, { category: "ghost" })])), /unknown category/);
  assert.throws(() => assertConsistent(dataOf([product(1, { subcategory: "nope" })])), /unknown subcategory/);
  assert.throws(() => assertConsistent(dataOf([product(1, { priceCents: 10.5 })])), /integer/);
});

// ---------- bounded payloads for the home page ----------

test("showcase and finder pools are bounded however large the catalogue", async () => {
  const repo = createInMemoryRepository(dataOf(many(600)));
  const showcase = await repo.getShowcase(5, 3);
  assert.ok(showcase.length <= 5 + 3 * 5);
  assert.ok(showcase.length < 30);
  const pool = await repo.getFinderPool(4);
  assert.ok(pool.length <= 3 * 2 * 4 + 12); // at most `rows` per region/licence combination
  assert.ok(pool.length < 100);
  assert.equal((await repo.getTopByCategory("cat-1", 5)).length, 5);
});

test("the finder pool gives exactly the same top results as the full catalogue for every filter combination", async () => {
  const products = many(120).map((p, i) => ({ ...p, region: (["EU", "UK", "WW", "US"] as const)[i % 4], licenceType: (["subscription", "perpetual", "second-hand"] as const)[i % 3] }));
  const repo = createInMemoryRepository(dataOf(products));
  const allViews = await repo.getProductsByIds(products.map((p) => p.id));
  const featuredFirst = [...allViews].sort((a, b) => Number(b.featured) - Number(a.featured));
  const pool = await repo.getFinderPool(4);
  const regions = [[], ["EU"], ["UK", "US"], ["EU", "UK", "WW", "US"]] as const;
  const types = [[], ["perpetual"], ["subscription", "second-hand"]] as const;
  for (const r of regions) {
    for (const t of types) {
      const f = { regions: [...r], types: [...t] };
      const expected = filterProducts(featuredFirst, f).slice(0, 4).map((p) => p.id);
      const actual = filterProducts(pool, f).slice(0, 4).map((p) => p.id);
      assert.deepEqual(actual, expected, `regions=${r.join()} types=${t.join()}`);
    }
  }
});

// ---------- the 20 temporary sample products still work ----------

test("sample catalogue: 20 products load through the adapter with ids equal to their slugs", () => {
  const data = loadSampleCatalogue();
  assert.equal(data.products.length, 20);
  assert.ok(data.products.every((p) => p.id === p.slug && p.familyId === p.id && p.currency === "EUR"));
  assert.doesNotThrow(() => assertConsistent(data));
  // sample "stock" counts became availability states: 0 -> out, 1-3 -> low, more -> in stock
  assert.equal(data.products.find((p) => p.slug === "demovault-password-manager")!.availability.status, "out-of-stock");
  assert.equal(data.products.find((p) => p.slug === "demosoft-pdf-pro")!.availability.status, "low-stock");
  assert.equal(data.products.find((p) => p.slug === "demosoft-office-suite")!.availability.status, "in-stock");
  assert.deepEqual([0, 1, 3, 4, 100].map(availabilityFromQuantity), ["out-of-stock", "low-stock", "low-stock", "in-stock", "in-stock"]);
});

test("sample catalogue: search, filters, sorting and detail pages behave as before", async () => {
  const repo = createInMemoryRepository(loadSampleCatalogue());
  const page = await repo.queryProducts(q());
  assert.equal(page.total, 20);
  assert.equal(page.pageCount, 1); // all 20 fit on one page, so /products looks exactly as it did
  assert.ok((await repo.queryProducts(q({ q: "backup" }))).items.some((p) => p.slug === "democloud-backup"));
  assert.ok((await repo.queryProducts(q({ category: "security" }))).items.every((p) => p.category.slug === "security"));
  assert.ok((await repo.queryProducts(q({ publisher: "demopixel" }))).items.every((p) => p.publisher.slug === "demopixel"));
  assert.ok((await repo.queryProducts(q({ region: "EU", type: "perpetual" }))).items.every((p) => p.region === "EU" && p.licenceType === "perpetual"));
  const cheap = (await repo.queryProducts(q({ sort: "price-asc" }))).items;
  assert.deepEqual(cheap.map((p) => p.priceCents), [...cheap.map((p) => p.priceCents)].sort((a, b) => a! - b!));
  assert.equal((await repo.getFeatured(6)).length, 6);
  assert.equal((await repo.getCategoryEntries()).length, 8);
  assert.equal((await repo.getPublisherEntries()).length, 8);

  for (const p of page.items) {
    const detail = await repo.resolveSlug(p.slug);
    assert.equal(detail?.redirectTo, null, p.slug);
    assert.ok(detail!.product.features.length > 0, `${p.slug} features`);
    assert.ok(detail!.product.included.length > 0, `${p.slug} included`); // now on the product itself
    assert.ok(detail!.product.requirements.length > 0, `${p.slug} requirements`);
    assert.ok(detail!.product.description, `${p.slug} description`);
  }
});

test("unknown licence data is shown as not specified, never as a default", () => {
  assert.equal(licenceTypeLabel(null), "Licence type not specified");
  assert.equal(regionLabel(null), "Region not specified");
  assert.equal(describeTerm(null, null), "Term not specified");
  assert.equal(describeTerm(null, "perpetual"), "No expiry");
  assert.equal(describeTerm(12, "subscription"), "1 year");
  assert.equal(describeTerm(24, "subscription"), "2 years");
  assert.equal(describeUsage(null, null), "Devices and users not specified");
  assert.equal(describeUsage(1, 1), "1 device · 1 user");
  assert.equal(describeUsage("unlimited", null), "Unlimited devices");
  assert.equal(canPurchase("unknown"), false);
});

// ---------- the lookup endpoint ----------

// The endpoint reads the catalogue through the repository seam; these tests serve the approved JSON from memory (PostgreSQL is exercised by storefront.integration.ts).
setCatalogueRepository(createInMemoryRepository(loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!));
const lookup = (ids: string) => GET(new Request(`http://localhost/api/catalogue/lookup?ids=${encodeURIComponent(ids)}`));

test("lookup endpoint returns only the requested products, in order", async () => {
  const res = await lookup("ms-windows-11-pro,not-a-product,adobe-photoshop");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { products: { id: string; description: string }[] };
  assert.deepEqual(body.products.map((p) => p.id), ["ms-windows-11-pro", "adobe-photoshop"]);
  assert.equal(JSON.stringify(body).includes("requirements"), false); // card data only, never the full record
  assert.deepEqual(((await (await lookup("")).json()) as { products: unknown[] }).products, []);
});

test("lookup endpoint rejects oversized or malformed id lists", async () => {
  assert.equal((await lookup(Array.from({ length: 101 }, (_, i) => `id${i}`).join(","))).status, 400);
  assert.equal((await lookup("ok,<script>")).status, 400);
  assert.equal((await lookup("a/b")).status, 400);
  assert.equal((await lookup("x".repeat(121))).status, 400);
  assert.equal((await lookup(Array.from({ length: 100 }, (_, i) => `id${i}`).join(","))).status, 200);
});

// ---------- architecture rules ----------

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}
const SRC = fileURLToPath(new URL("../../", import.meta.url));

test("components and client code never import the server-only catalogue access layer", () => {
  const server = /from\s+["']@\/lib\/catalogue(\/(index|source|approved|repository))?["']/;
  const offenders = sourceFiles(join(SRC, "components"))
    .filter((f) => server.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f));
  assert.deepEqual(offenders, []);
  for (const f of sourceFiles(SRC)) {
    const text = readFileSync(f, "utf8");
    if (/^["']use client["']/.test(text)) assert.equal(/node:fs|@\/lib\/catalogue\/(source|approved)|@\/data\/sample/.test(text), false, relative(SRC, f));
  }
});

test("the layout no longer sends the catalogue to the browser", () => {
  const layout = readFileSync(join(SRC, "app", "layout.tsx"), "utf8");
  assert.equal(/getAllProducts|getBasketProducts|getProductSlugs|productIds=|products=\{/.test(layout), false);
  for (const page of ["compare", "wishlist"]) {
    assert.equal(/getAllProducts/.test(readFileSync(join(SRC, "app", "(store)", page, "page.tsx"), "utf8")), false, page);
  }
});

test("the temporary per-category product facts are read only by the sample adapter", () => {
  const readers = sourceFiles(SRC).filter((f) => /sample-details/.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f).replaceAll("\\", "/"));
  assert.deepEqual(readers, ["data/sample-adapter.ts"]);
});

// ---------- home shelf ----------

test("a shelf lists each variant as its own card, filtered by taxonomy or the best-seller flag", async () => {
  const products = [
    product(1, { category: "cat-1", bestSeller: true }),
    product(2, { category: "cat-1", familyId: "fam" }),
    product(3, { category: "cat-1", familyId: "fam", bestSeller: true }),
    product(4, { category: "cat-2" }),
  ];
  const repo = createInMemoryRepository(dataOf(products));
  const ids = async (spec: Parameters<typeof repo.getShelf>[0], limit = 10) => (await repo.getShelf(spec, limit)).map((p) => p.id).sort();
  assert.deepEqual(await ids({ any: [{ category: "cat-1" }], order: "curated" }), ["p1", "p2", "p3"]);
  assert.equal((await ids({ bestSeller: true, order: "curated" })).length, 2);
  assert.equal((await ids({ order: "newest" })).length, 4);
  assert.equal((await ids({ order: "newest" }, 2)).length, 2);
  // A matcher that names nothing never matches the whole catalogue.
  assert.deepEqual(await ids({ any: [{}], order: "curated" }), []);
  assert.deepEqual(await ids({ any: [{ category: "ghost" }], order: "curated" }), []);
});
