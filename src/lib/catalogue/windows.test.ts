// Windows catalogue: the template every other top-level category follows. Runs against the real approved
// catalogue, so it pins both behaviour (search, filters, sorting, pagination, relationships, navigation)
// and honesty (reference products carry no price/stock and can never be purchased).

import assert from "node:assert/strict";
import { test } from "node:test";
import { PRIMARY_NAVIGATION } from "@/lib/navigation.config";
import { buildNavMenus } from "@/lib/navigation";
import { AVAILABILITY_TEXT, effectiveAvailability, formatPrice, isOrderable, toBasketProduct } from "@/lib/format";
import { loadApprovedCatalogue } from "./approved";
import { parseQuery, queryToSearch } from "./query";
import { createInMemoryRepository } from "./repository";
import { APPROVED_DIR } from "./approved";
import { setCatalogueRepository } from "./source";
import type { CatalogueQuery, Product } from "@/types/catalogue";

const data = loadApprovedCatalogue(APPROVED_DIR)!;
const repo = createInMemoryRepository(data);
const windows = data.products.filter((p) => p.category === "windows");
const q = (o: Partial<CatalogueQuery> = {}): CatalogueQuery => ({ sort: "featured", page: 1, ...o });
const names = async (o: Partial<CatalogueQuery>) => (await repo.queryProducts(q({ category: "windows", ...o }))).items.map((p) => p.name);

test("Windows is a category with Windows 11, 10, 8 and 7 subcategories", async () => {
  const c = await repo.getCategoryDetail("windows");
  assert.ok(c);
  assert.deepEqual(c.subcategories.map((s) => s.slug), ["windows-11", "windows-10", "windows-8", "windows-7"]);
  assert.ok(c.subcategories.every((s) => s.familyCount > 0));
  assert.equal(c.familyCount, new Set(windows.map((p) => p.familyId)).size);
  assert.equal(await repo.getCategoryDetail("no-such-category"), null);
  // Windows Server stays in Operating Systems; the legacy "windows-client" subcategory is gone (redirected in next.config.ts).
  assert.deepEqual((await repo.getCategoryDetail("operating-systems"))!.subcategories.map((s) => s.slug), ["windows-server"]);
});

test("every reference product in the brief exists exactly once, with the right subcategory", () => {
  const expected: Record<string, string[]> = {
    "windows-11": ["windows-11-pro", "windows-11-home", "windows-11-pro-upgrade", "windows-11-enterprise", "windows-11-pro-office-2021-pro-plus-bundle", "windows-11-pro-avast-premium-security-bundle", "windows-11-pro-multidevice"],
    "windows-10": ["windows-10-pro", "windows-10-home", "windows-10-pro-upgrade", "windows-10-pro-office-2019-pro-plus-bundle", "windows-10-home-mcafee-total-protection-bundle", "office-2016-professional-windows-10-home-mcafee-total-protection-bundle", "windows-10-iot-enterprise"],
    "windows-8": ["windows-8-1-pro"],
    "windows-7": ["windows-7-pro", "windows-7-home-premium", "windows-7-ultimate"],
  };
  for (const [sub, slugs] of Object.entries(expected)) {
    assert.deepEqual(windows.filter((p) => p.subcategory === sub).map((p) => p.slug).sort(), [...slugs].sort(), sub);
  }
  assert.equal(windows.length, 18);
  assert.equal(new Set(windows.map((p) => p.id)).size, windows.length);
  assert.equal(new Set(windows.map((p) => p.slug)).size, windows.length);
});

test("existing Windows product ids, slugs and familyIds are unchanged", async () => {
  for (const [id, slug] of [["ms-windows-11-pro", "windows-11-pro"], ["ms-windows-11-home", "windows-11-home"]]) {
    const p = data.products.find((x) => x.id === id)!;
    assert.equal(p.slug, slug);
    assert.equal(p.familyId, id);
    assert.equal((await repo.resolveSlug(slug))!.redirectTo, null);
  }
  assert.equal((await repo.resolveSlug("windows-server-2025-standard"))!.product.category.slug, "operating-systems");
});

test("slug aliases keep resolving and redirect to the current slug", async () => {
  const withAlias = createInMemoryRepository({ ...data, products: data.products.map((p) => (p.id === "ms-windows-10-pro" ? { ...p, slugAliases: ["windows-10-professional"] } : p)) });
  const hit = (await withAlias.resolveSlug("windows-10-professional"))!;
  assert.equal(hit.redirectTo, "windows-10-pro");
  assert.equal(hit.product.id, "ms-windows-10-pro");
});

test("families and variants: Windows 11 Pro has two variants; other products are standalone", async () => {
  const pro = (await repo.resolveSlug("windows-11-pro"))!.product;
  assert.deepEqual(pro.variants.map((v) => v.slug), ["windows-11-pro-multidevice"]);
  assert.equal(new Set(windows.filter((p) => p.familyId === "ms-windows-11-pro").map((p) => p.id)).size, 2);
  const multi = windows.filter((p) => p.familyId !== p.id);
  assert.deepEqual(multi.map((p) => p.id), ["ms-windows-11-pro-multidevice"]);
  // The category listing shows one card per family.
  const all = (await repo.queryProducts(q({ category: "windows" }))).items;
  assert.equal(all.length, 17);
  assert.equal(all.find((p) => p.familyId === "ms-windows-11-pro")!.family!.count, 2);
});

test("structured attributes: edition, kind, architecture; unknown facts stay unknown", () => {
  const by = (id: string) => data.products.find((p) => p.id === id)!;
  assert.deepEqual([by("ms-windows-11-pro").edition, by("ms-windows-11-pro").architecture], ["Pro", "64-bit"]);
  assert.equal(by("ms-windows-11-pro-upgrade").kind, "upgrade");
  assert.equal(by("ms-bundle-win11-pro-office-2021-pro-plus").kind, "bundle");
  assert.equal(by("ms-windows-7-ultimate").architecture, "32-bit / 64-bit");
  assert.equal(by("ms-windows-10-pro").licenceType, null); // the listing does not say "lifetime", so we do not either
  assert.equal(by("ms-windows-10-home").licenceType, "perpetual"); // "Lifetime ESD licence"
  for (const p of windows) {
    assert.equal(p.activation, null, p.id);
    assert.equal(p.region, null, p.id);
    assert.equal(p.sku, null, p.id);
  }
});

test("reference products carry no price, stock or discount and cannot be purchased", async () => {
  const views = await repo.getProductsByIds(windows.map((p) => p.id));
  assert.equal(views.length, windows.length);
  for (const v of views) {
    assert.equal(v.priceCents, null, v.id);
    assert.equal(v.priceBasis, null, v.id);
    assert.equal(v.listPriceCents, null, v.id);
    assert.equal(v.availability.status, "unknown", v.id);
    assert.equal(isOrderable(v), false, v.id);
    assert.equal(toBasketProduct(v).purchasable, false, v.id);
    assert.equal(AVAILABILITY_TEXT[effectiveAvailability(v)], "Not yet available to order");
    assert.equal(formatPrice(v.priceCents), "Price unavailable");
  }
  assert.deepEqual(await repo.getDeals(10), []);
});

test("a record claiming stock without a LicenseHub price is still treated as a reference product", () => {
  const claim = { priceCents: null, priceBasis: null, availability: { status: "in-stock" as const, quantity: null, text: null, delivery: null } };
  assert.equal(isOrderable(claim), false);
  assert.equal(effectiveAvailability(claim), "unknown");
  const referencePrice = { ...claim, priceCents: 100, priceBasis: "publisher-reference" as const };
  assert.equal(isOrderable(referencePrice), false);
  assert.equal(isOrderable({ ...referencePrice, priceBasis: "licensehub" as const }), true);
});

test("a real commercial Windows product would be orderable and sorts before reference products", async () => {
  const commercial = windows.map((p): Product => (p.id === "ms-windows-10-home" ? { ...p, priceCents: 4900, priceBasis: "licensehub", availability: { status: "in-stock", quantity: null, text: null, delivery: null } } : p));
  const live = createInMemoryRepository({ ...data, products: commercial });
  const asc = (await live.queryProducts(q({ category: "windows", sort: "price-asc" }))).items;
  const desc = (await live.queryProducts(q({ category: "windows", sort: "price-desc" }))).items;
  assert.equal(asc[0].id, "ms-windows-10-home");
  assert.equal(desc[0].id, "ms-windows-10-home");
  assert.equal((await live.queryProducts(q({ category: "windows", sort: "availability" }))).items[0].id, "ms-windows-10-home");
  const orderable = await live.queryProducts(q({ category: "windows", availability: "orderable" }));
  assert.deepEqual(orderable.items.map((p) => p.id), ["ms-windows-10-home"]);
  // Orderable-only listings never include reference products.
  assert.ok((await live.queryProducts(q({ category: "windows", availability: "reference" }))).items.every((p) => p.id !== "ms-windows-10-home"));
});

test("a publisher reference price is not a selling price when sorting", async () => {
  const mixed = windows.slice(0, 6).map((p, i): Product => (i === 0 ? { ...p, priceCents: 100, priceBasis: "publisher-reference" } : i === 1 ? { ...p, priceCents: 9000, priceBasis: "licensehub", availability: { status: "in-stock", quantity: null, text: null, delivery: null } } : p));
  const small = createInMemoryRepository({ ...data, products: mixed });
  const items = (await small.queryProducts(q({ sort: "price-asc" }))).items;
  assert.equal(items[0].id, mixed[1].id); // the LicenseHub price outranks the cheaper publisher reference price
});

test("search finds Windows products by name, edition, family, subcategory, platform, architecture and in any word order", async () => {
  assert.ok((await names({ q: "Windows 11 Pro" })).includes("Windows 11 Pro"));
  assert.ok((await names({ q: "pro windows 11" })).includes("Windows 11 Pro"));
  assert.ok((await names({ q: "Ultimate" })).includes("Windows 7 Ultimate"));
  assert.ok((await names({ q: "IoT" })).includes("Windows 10 IoT Enterprise"));
  assert.ok((await names({ q: "Home Premium" })).includes("Windows 7 Home Premium"));
  assert.ok((await names({ q: "McAfee" })).length >= 2);
  assert.ok((await names({ q: "microsoft" })).length >= 17);
  assert.ok((await names({ q: "32-bit" })).includes("Windows 7 Professional"));
  assert.deepEqual(await names({ q: "no-such-windows" }), []);
  // Identity matches rank above mentions in descriptions.
  const top = (await repo.queryProducts(q({ q: "Windows 10 Home" }))).items[0];
  assert.equal(top.name, "Windows 10 Home");
  // Search by SKU works once a SKU exists.
  const skud = createInMemoryRepository({ ...data, products: data.products.map((p) => (p.id === "ms-windows-7-ultimate" ? { ...p, sku: "LH-W7-ULT" } : p)) });
  assert.equal((await skud.queryProducts(q({ q: "LH-W7-ULT" }))).items[0].id, "ms-windows-7-ultimate");
});

test("filters: version, edition, architecture, availability, and facets are scoped to the category", async () => {
  assert.ok((await repo.queryProducts(q({ category: "windows", subcategory: "windows-7" }))).items.every((p) => p.subcategory?.slug === "windows-7"));
  assert.deepEqual((await names({ subcategory: "windows-8" })), ["Windows 8.1 Pro"]);
  assert.ok((await names({ edition: "Pro" })).every((n) => /Pro/.test(n)));
  assert.ok((await repo.queryProducts(q({ category: "windows", architecture: "64-bit" }))).items.every((p) => p.architecture === "64-bit"));
  assert.equal((await repo.queryProducts(q({ category: "windows", edition: "Nope" }))).query.edition, undefined); // unknown values are dropped
  const f = await repo.getFilterFacets({ category: "windows" });
  assert.ok(f.editions.includes("Pro") && f.editions.includes("Home") && f.editions.includes("Ultimate"));
  assert.deepEqual(f.architectures, ["32-bit / 64-bit", "64-bit"]);
  assert.deepEqual(f.regions, []); // nothing states a region, so no region filter is offered
  assert.deepEqual(f.availability, []); // only reference products exist: an availability filter would be meaningless
  assert.deepEqual(f.publishers.map((p) => p.slug), ["microsoft"]);
  const global = await repo.getFilterFacets();
  assert.ok(global.editions.length >= f.editions.length);
});

test("sorting and pagination are stable and complete", async () => {
  const seen: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await repo.queryProducts(q({ category: "windows", sort: "name-asc", page }));
    if (page > r.pageCount) break;
    seen.push(...r.items.map((p) => p.id));
  }
  assert.equal(new Set(seen).size, seen.length); // no overlap between pages
  assert.equal(seen.length, 17);
  const sorted = (await repo.queryProducts(q({ category: "windows", sort: "name-asc" }))).items.map((p) => p.name);
  assert.deepEqual(sorted, [...sorted].sort((a, b) => a.localeCompare(b)));
  const far = await repo.queryProducts(q({ category: "windows", page: 99 }));
  assert.equal(far.page, far.pageCount); // out-of-range pages are clamped
  assert.equal(queryToSearch(parseQuery({ category: "windows", edition: "Pro", architecture: "64-bit", availability: "reference", sort: "availability" })), "?category=windows&edition=Pro&architecture=64-bit&availability=reference&sort=availability");
});

test("relationships: related, upgrades, bundles and bundle components point at the right products", async () => {
  const pro = (await repo.resolveSlug("windows-11-pro"))!.product;
  assert.deepEqual(pro.relations.related.map((r) => r.slug), ["windows-11-home", "windows-11-enterprise", "windows-10-pro"]);
  assert.deepEqual(pro.relations.bundles.map((r) => r.slug), ["windows-11-pro-office-2021-pro-plus-bundle", "windows-11-pro-avast-premium-security-bundle"]);
  assert.ok(pro.relations.bundles.every((b) => b.kind === "bundle"));
  const home = (await repo.resolveSlug("windows-11-home"))!.product;
  assert.deepEqual(home.relations.upgrades.map((r) => r.slug), ["windows-11-pro-upgrade"]);
  const bundle = (await repo.resolveSlug("windows-11-pro-office-2021-pro-plus-bundle"))!.product;
  assert.deepEqual(bundle.included, ["Windows 11 Pro licence", "Office 2021 Professional Plus licence"]);
  assert.ok(bundle.relations.related.some((r) => r.id === "ms-windows-11-pro"));
  // Every relation target exists, is never the product itself, and every bundle listed under a product is a bundle.
  const ids = new Set(data.products.map((p) => p.id));
  for (const p of windows) {
    for (const [kind, list] of Object.entries(p.relations)) for (const id of list) assert.ok(ids.has(id) && id !== p.id, `${p.id}.${kind} -> ${id}`);
    for (const id of p.relations.bundles) assert.equal(data.products.find((x) => x.id === id)!.kind, "bundle", p.id);
  }
  // Components that are not in the catalogue (Office 2021, McAfee, Avast) are not fabricated as relations.
  assert.ok(!windows.some((p) => p.relations.related.some((id) => /office|mcafee|avast/i.test(id) && !id.startsWith("ms-bundle"))));
});

test("product detail carries rich licence information without invented facts", async () => {
  const { product } = (await repo.resolveSlug("windows-11-pro"))!;
  assert.equal(product.edition, "Pro");
  assert.equal(product.architecture, "64-bit");
  assert.ok(product.requirements.some((r) => r.includes("TPM 2.0")));
  assert.ok(product.features.length >= 3);
  assert.equal(product.activation, null);
  assert.equal(product.availability.delivery, null);
  const old = (await repo.resolveSlug("windows-7-pro"))!.product;
  assert.ok(old.description?.includes("14 January 2020"));
  assert.ok(old.requirements.some((r) => r.startsWith("Minimum: 1 GHz")));
});

test("navigation: order is fixed, Windows is data-driven and every referenced slug and link resolves", async () => {
  assert.deepEqual(PRIMARY_NAVIGATION.map((n) => n.label), ["Windows", "Office", "Microsoft 365", "Antivirus", "VPN", "Server", "CAD", "Autodesk", "Utility", "Bundles"]);
  const win = PRIMARY_NAVIGATION[0];
  assert.deepEqual(win.categoryLinks.map((c) => c.label), ["Windows 11", "Windows 10", "Windows 8", "Windows 7"]);
  assert.deepEqual(win.sections[0].items.map((i) => i.label), ["Windows 11 Professional", "Windows 11 Home", "Windows 10 Professional", "Windows 10 Home", "Windows 8.1 Professional"]);
  const subs = new Set((await repo.getCategoryDetail("windows"))!.subcategories.map((s) => s.slug));
  for (const link of win.categoryLinks) {
    const params = new URL(link.href!, "http://x").searchParams;
    assert.equal(params.get("category"), "windows");
    assert.ok(subs.has(params.get("subcategory")!), link.label);
  }
  for (const item of win.sections.flatMap((s) => s.items)) assert.ok(await repo.resolveSlug(item.slug!), item.label);

  setCatalogueRepository(repo); // the menu reads the catalogue through the repository seam; here the in-memory reference copy
  const menus = await buildNavMenus();
  setCatalogueRepository(null);
  const menu = menus.find((m) => m.id === "windows")!;
  assert.ok(menu.sections[0].links.every((l) => l.listed && l.href.startsWith("/products/windows-")));
  assert.equal(menu.viewAll.href, "/products?category=windows");
  // The promo shows a real catalogue record with no invented price, discount or stock.
  assert.equal(menu.promo!.title, "Windows 11 Pro");
  assert.equal(menu.promo!.priceCents, null);
  assert.equal(menu.promo!.listPriceCents, null);
  assert.equal(menu.promo!.purchasable, false);
  assert.equal(menu.promo!.eyebrow, "Featured product");
});

test("no fake best-seller, stock or discount claims anywhere in the Windows records", () => {
  const text = JSON.stringify(windows);
  assert.equal(/best[- ]?sell|in stock|bestseller|\d+% off|trustpilot|reviews?\b/i.test(text), false);
  assert.ok(windows.every((p) => p.badges.length === 0));
});

test("provenance is recorded per group and never attributes requirements or commercial facts to the identity site", () => {
  for (const p of windows) {
    const prov = p.provenance;
    assert.ok(prov.identity?.source && prov.identity.url, p.id);
    assert.equal(prov.identity!.verified, false, `${p.id}: identity is a reference listing, not verified supply`);
    assert.equal(prov.commercial?.source, null, p.id);
    assert.equal(prov.images?.source, null, p.id);
    // Requirements either have a Microsoft source or are absent: they are never sourced to the identity site.
    const hasRequirements = p.requirements.minimum.length > 0;
    assert.equal(Boolean(prov.requirements), hasRequirements, `${p.id}: requirements and their provenance go together`);
    if (prov.requirements) assert.match(prov.requirements.url ?? "", /^https:\/\/([a-z.]+\.)?microsoft\.com\//, p.id);
    assert.doesNotMatch(prov.requirements?.url ?? "", /mrkeyshop/, p.id);
  }
  const by = (id: string) => data.products.find((p) => p.id === id)!;
  assert.equal(by("ms-windows-10-pro").provenance.requirements!.verified, true); // checked against Microsoft's page on 2026-10-27
  assert.equal(by("ms-windows-11-pro").provenance.requirements!.verified, false); // carried over, not re-checked
  assert.deepEqual(by("ms-windows-8-1-pro").requirements, { general: [], minimum: [], recommended: [] }); // no verified source: unknown stays unknown
  assert.ok(by("ms-windows-10-pro").requirements.minimum.includes("32 GB or larger hard disk")); // Microsoft's single figure, not a per-architecture guess
});
