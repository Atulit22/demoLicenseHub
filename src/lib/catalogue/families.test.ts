// Product-family listing, suggestions, deals and the production copy audit.
// Products built here are SYNTHETIC test data.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { filterProducts } from "@/lib/filterProducts";
import { cardFacts, discountPercent } from "@/lib/format";
import { NO_RELATIONS, type CatalogueData, type CatalogueQuery, type Product } from "@/types/catalogue";
import { createInMemoryRepository } from "./repository";

const PUBLISHERS = ["pub-a", "pub-b"].map((slug) => ({ slug, name: slug.toUpperCase(), description: "" }));
const CATEGORIES = [
  { slug: "cat-1", name: "Cat 1", description: "", subcategories: [{ slug: "sub-1", name: "Sub 1" }] },
  { slug: "cat-2", name: "Cat 2", description: "" },
];

function product(id: string, o: Partial<Product> = {}): Product {
  return {
    id, familyId: id, slug: `slug-${id}`, slugAliases: [], sku: `SKU-${id}`, name: `Synthetic ${id}`, variantLabel: null,
    publisher: "pub-a", category: "cat-1", subcategory: null, platforms: [], architecture: null, edition: null, kind: "licence", provenance: {}, shortDescription: null, description: `Description ${id}`,
    features: [], included: [], requirements: { general: [], minimum: [], recommended: [] }, activation: null,
    licenceType: "subscription", termMonths: 12, region: "EU", regionNote: null, devices: 1, users: 1, priceCents: 1000, priceBasis: "licensehub", listPriceCents: null, grossPriceCents: null,
    vatClass: "unknown", currency: "EUR", availability: { status: "in-stock", quantity: null, text: null, delivery: null }, images: [], relations: NO_RELATIONS,
    featured: false, badges: [], source: { name: "TEST", id: null, url: null, importedAt: null }, ...o,
  };
}
const dataOf = (products: Product[]): CatalogueData => ({ products, publishers: PUBLISHERS, categories: CATEGORIES });
const q = (o: Partial<CatalogueQuery> = {}): CatalogueQuery => ({ sort: "featured", page: 1, ...o });
const out = { status: "out-of-stock" as const, quantity: 0, text: null, delivery: null };

/** A 3-variant family, a look-alike product that is NOT in the family, and two standalone products. */
const FAMILY = [
  product("w1", { familyId: "win", name: "Synthetic OS 1 PC", priceCents: 2000, devices: 1, featured: true }),
  product("w3", { familyId: "win", name: "Synthetic OS 3 PCs", priceCents: 5000, devices: 3 }),
  product("w5", { familyId: "win", name: "Synthetic OS 5 PCs", priceCents: 1500, devices: 5, availability: out }),
  product("lookalike", { name: "Synthetic OS 1 PC", priceCents: 900 }), // same name, different family: must stay separate
  product("solo", { category: "cat-2", publisher: "pub-b", priceCents: 700 }),
];

test("a listing shows one card per family, priced from the cheapest purchasable variant", async () => {
  const repo = createInMemoryRepository(dataOf(FAMILY));
  const page = await repo.queryProducts(q({ sort: "price-asc" }));
  assert.equal(page.total, 3); // 5 records: the 3-variant family is one card, plus the look-alike and the standalone product
  const win = page.items.find((p) => p.familyId === "win")!;
  assert.deepEqual(win.family, { count: 3, fromPriceCents: 2000 }); // the 1,500 variant is out of stock, so it is not the "from" price
  assert.equal(win.id, "w1");
  assert.equal(page.items.filter((p) => p.familyId === "win").length, 1);
});

test("products that merely look alike are never merged", async () => {
  const repo = createInMemoryRepository(dataOf(FAMILY));
  const items = (await repo.queryProducts(q())).items;
  assert.ok(items.some((p) => p.id === "lookalike" && p.family === null));
  assert.equal(items.find((p) => p.id === "solo")!.family, null);
});

test("filters apply to variants first, so a family is represented by a matching variant", async () => {
  const repo = createInMemoryRepository(dataOf(FAMILY));
  const threePcs = await repo.queryProducts(q({ q: "3 PCs" }));
  assert.equal(threePcs.total, 1);
  assert.equal(threePcs.items[0].id, "w3");
  assert.equal(threePcs.items[0].family, null); // only one variant matches, so it is shown as a single product
  assert.equal((await repo.queryProducts(q({ category: "cat-2" }))).total, 1);
});

test("a family whose variants are all unavailable still lists, from its cheapest variant", async () => {
  const repo = createInMemoryRepository(dataOf([product("a1", { familyId: "f", priceCents: 300, availability: out }), product("a2", { familyId: "f", priceCents: 200, availability: out })]));
  const [card] = (await repo.queryProducts(q())).items;
  assert.deepEqual(card.family, { count: 2, fromPriceCents: 200 });
});

test("pagination counts cards, not variant records", async () => {
  const many: Product[] = [];
  for (let i = 0; i < 30; i++) for (let j = 0; j < 3; j++) many.push(product(`f${i}-${j}`, { familyId: `f${i}`, name: `Family ${String(i).padStart(2, "0")} v${j}`, priceCents: 1000 + j }));
  const repo = createInMemoryRepository(dataOf(many));
  const p1 = await repo.queryProducts(q());
  assert.equal(p1.total, 30);
  assert.equal(p1.pageCount, 2);
  assert.equal(p1.items.length, 24);
  assert.equal(await repo.getTotalCount(), 30);
});

test("featured, showcase and category links collapse families too", async () => {
  const repo = createInMemoryRepository(dataOf(FAMILY.map((p) => ({ ...p, featured: true }))));
  const featured = await repo.getFeatured(10);
  assert.equal(featured.filter((p) => p.familyId === "win").length, 1);
  assert.equal((await repo.getShowcase(5, 2)).filter((p) => p.familyId === "win").length, 1);
  assert.equal((await repo.getTopByCategory("cat-1", 10)).filter((p) => p.familyId === "win").length, 1);
});

test("the finder pool still gives the exact top results when families span several region / licence mixes", async () => {
  const products: Product[] = [];
  for (let i = 0; i < 60; i++) {
    const fam = `fam${i % 15}`; // 15 families, 4 members each, in different mixes
    products.push(product(`m${i}`, { familyId: fam, name: `Name ${String(i).padStart(2, "0")}`, region: (["EU", "UK", "WW"] as const)[i % 3], licenceType: (["subscription", "perpetual"] as const)[i % 2], featured: i % 7 === 0 }));
  }
  const repo = createInMemoryRepository(dataOf(products));
  const all = await repo.getProductsByIds(products.map((p) => p.id));
  const ordered = [...all].sort((a, b) => Number(b.featured) - Number(a.featured));
  const pool = await repo.getFinderPool(4);
  const oneRowPerFamily = (list: typeof all) => {
    const seen = new Set<string>();
    return list.filter((p) => !seen.has(p.familyId) && !!seen.add(p.familyId));
  };
  for (const regions of [[], ["EU"], ["UK", "WW"]] as const) {
    for (const types of [[], ["perpetual"], ["subscription"]] as const) {
      const f = { regions: [...regions], types: [...types] };
      const expected = oneRowPerFamily(filterProducts(ordered, f)).slice(0, 4).map((p) => p.id);
      const actual = oneRowPerFamily(filterProducts(pool, f)).slice(0, 4).map((p) => p.id);
      assert.deepEqual(actual, expected, `regions=${regions.join()} types=${types.join()}`);
    }
  }
});

test("deals are only real reductions, biggest first, and never fabricated", async () => {
  const repo = createInMemoryRepository(dataOf([
    product("d1", { priceCents: 800, listPriceCents: 1000 }), // 20%
    product("d2", { priceCents: 500, listPriceCents: 1000 }), // 50%
    product("n1", { priceCents: 1000, listPriceCents: 1000 }), // equal: not a deal
    product("n2", { priceCents: 1200, listPriceCents: 1000 }), // list below price: not a deal
    product("n3", { priceCents: 100 }), // no list price
    product("d3", { priceCents: 100, listPriceCents: 1000, availability: out }), // cannot be bought
  ]));
  assert.deepEqual((await repo.getDeals(10)).map((p) => p.id), ["d2", "d1"]);
  assert.equal(discountPercent(800, 1000), 20);
  assert.equal(discountPercent(1000, 1000), 0);
  assert.equal(discountPercent(1200, 1000), 0);
  assert.equal(discountPercent(500, null), 0);
});

test("suggestions are deterministic, honest and exclude the product's own family", async () => {
  const peers = Array.from({ length: 6 }, (_, i) => product(`c${i}`, { name: `Peer ${i}`, category: "cat-1", publisher: i < 3 ? "pub-a" : "pub-b", featured: i === 4 }));
  const repo = createInMemoryRepository(dataOf([...FAMILY.slice(0, 3), ...peers, product("other", { category: "cat-2", publisher: "pub-b" })]));
  const a = (await repo.resolveSlug("slug-w1"))!.product.suggestions;
  const b = (await repo.resolveSlug("slug-w1"))!.product.suggestions;
  assert.deepEqual(a, b); // same input, same output
  const ids = [...a.similar, ...a.samePublisher].map((p) => p.id);
  assert.ok(!ids.some((id) => ["w1", "w3", "w5"].includes(id)), "no sibling variants among suggestions");
  assert.ok(a.similar.length <= 4 && a.samePublisher.length <= 4);
  assert.equal(a.similar[0].id, "c4"); // featured peer ranks first
  assert.equal(new Set(ids).size, ids.length); // nothing appears in two sections
  assert.ok(ids.every((id) => id !== "other")); // other category and other publisher
});

test("explicit relations are not repeated as suggestions", async () => {
  const repo = createInMemoryRepository(dataOf([
    product("main", { relations: { related: ["r1"], recommended: [], bundles: [], upgrades: [] } }),
    product("r1"), product("r2"), product("r3"),
  ]));
  const { relations, suggestions } = (await repo.resolveSlug("slug-main"))!.product;
  assert.deepEqual(relations.related.map((p) => p.id), ["r1"]);
  assert.ok(![...suggestions.similar, ...suggestions.samePublisher].some((p) => p.id === "r1"));
});

test("detail carries the data the variant picker needs for every sibling", async () => {
  const repo = createInMemoryRepository(dataOf(FAMILY));
  const { variants } = (await repo.resolveSlug("slug-w1"))!.product;
  assert.deepEqual(variants.map((s) => s.id).sort(), ["w3", "w5"]);
  const w3 = variants.find((s) => s.id === "w3")!;
  assert.deepEqual([w3.devices, w3.termMonths, w3.licenceType, w3.region, w3.priceCents, w3.sku], [3, 12, "subscription", "EU", 5000, "SKU-w3"]);
  assert.equal(variants.find((s) => s.id === "w5")!.availability, "out-of-stock");
});

test("every variant is addressable by its own slug, so a deep link selects it", async () => {
  const repo = createInMemoryRepository(dataOf(FAMILY));
  for (const p of FAMILY.slice(0, 3)) assert.equal((await repo.resolveSlug(p.slug))!.product.id, p.id);
});

test("card facts list only what is known", () => {
  const known = cardFacts({ licenceType: "subscription", region: "EU", termMonths: 12, devices: 3, users: 1, platforms: ["Windows 11", "macOS", "Linux"] });
  assert.deepEqual(known.primary, ["Subscription", "EU", "Windows 11, macOS"]);
  assert.deepEqual(known.secondary, ["3 devices · 1 user", "1 year"]);
  const unknown = cardFacts({ licenceType: null, region: null, termMonths: null, devices: null, users: null, platforms: [] });
  assert.deepEqual(unknown, { primary: [], secondary: [] });
  assert.deepEqual(cardFacts({ licenceType: "perpetual", region: null, termMonths: null, devices: null, users: 2, platforms: [] }), { primary: ["Perpetual licence"], secondary: ["2 users", "No expiry"] });
});

// ---------- production copy audit ----------

const SRC = fileURLToPath(new URL("../../", import.meta.url));
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "data" ? [] : files(path); // src/data holds the temporary fixtures
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}
/** Source without comments, so developer notes are not mistaken for customer-facing copy. */
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("no customer-facing source mentions the old demo identity", () => {
  const banned = /demo(soft|forge|shield|cloud|pixel|vault|code|works)|\bdemo\b|demonstration|not for purchase|sample (catalogue|data|product)|placeholder (data|publishers)|illustrative/i;
  const offenders = files(SRC)
    .filter((f) => !/[\\/]HeaderSearch\.tsx$/.test(f)) // "placeholder" there is the HTML input attribute
    // Server-only demo-environment tooling (seed/reset scripts and their safety checks); never imported by UI code.
    .filter((f) => !/[\\/]server[\\/]demo[\\/]/.test(f) && !/[\\/]server[\\/]repositories[\\/]demoData\.ts$/.test(f))
    .flatMap((f) => (banned.test(code(f)) ? [relative(SRC, f).replaceAll("\\", "/")] : []));
  assert.deepEqual(offenders, []);
});

test("no customer-facing source shows the old internal project name (the brand is Tresbizz)", () => {
  // Case-sensitive on purpose: lowercase "licensehub" is a technical identifier (price basis, storage keys) and the LicenseHubMark
  // component name is an internal code name. Capitalised prose, and the wordmark split across tags ("License<tspan>Hub"), are branding.
  const old = /LicenseHub(?!Mark)|License\s*<[^>]*>\s*Hub|License Hub/;
  const offenders = files(SRC).filter((f) => old.test(code(f))).map((f) => relative(SRC, f).replaceAll("\\", "/"));
  assert.deepEqual(offenders, []);
});

test("VAT is never shown as a rate", () => {
  // The ONE place a rate may be written is lib/site.ts, quoting the client's price list ("5% VAT is applicable for customers within the UAE"); the amount
  // charged always comes from TAX_RULES_JSON, never from this text.
  const offenders = files(SRC).filter((f) => !/[\\/]lib[\\/]site\.ts$/.test(f)).filter((f) => /VAT \(\d|Demo VAT|\d+% VAT/i.test(code(f))).map((f) => relative(SRC, f));
  assert.deepEqual(offenders, []);
});
