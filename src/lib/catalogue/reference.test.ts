// Tests against the catalogue the storefront actually serves (data/catalogue/approved): the real
// publisher-reference products. These pin the honesty rules as much as the behaviour: no invented prices,
// nothing purchasable, every record traceable to a publisher URL.

import assert from "node:assert/strict";
import { test } from "node:test";
import { priceBasket } from "@/lib/basket/pricing";
import { addItem, parseBasket } from "@/lib/basket/store";
import { toBasketProduct } from "@/lib/format";
import { buildPicker } from "@/lib/variantPicker";
import { addToCompare } from "@/lib/compare/store";
import { addToWishlist } from "@/lib/wishlist/store";
import { loadApprovedCatalogue } from "./approved";
import { createInMemoryRepository } from "./repository";
import { APPROVED_DIR } from "./approved";
import { toVariantSummary } from "./views";
import type { CatalogueQuery, Product } from "@/types/catalogue";

const data = loadApprovedCatalogue(APPROVED_DIR)!;
const repo = createInMemoryRepository(data);
const q = (o: Partial<CatalogueQuery> = {}): CatalogueQuery => ({ sort: "featured", page: 1, ...o });
const names = async (o: Partial<CatalogueQuery>) => (await repo.queryProducts(q(o))).items.map((p) => p.name);

test("the served catalogue is the real-product dataset", () => {
  assert.ok(data, "an approved catalogue exists");
  assert.ok(data.products.length >= 50 && data.products.length <= 60);
  assert.deepEqual(data.publishers.map((p) => p.slug).sort(), ["adobe", "autodesk", "jetbrains", "microsoft"]);
  const text = JSON.stringify(data);
  assert.equal(/demo(soft|forge|shield|cloud|pixel|vault|code|works)|tresbizz|sample data/i.test(text), false);
});

test("every record has a publisher source URL and an import time, and no invented commercial facts", () => {
  for (const p of data.products) {
    // Windows identities are reference listings (scripts/catalogue/reference/windows.ts); everything else cites publisher pages.
    const reference = p.source.name.startsWith("Reference catalogue");
    assert.match(p.source.url ?? "", reference ? /^https:\/\/mrkeyshop\.com\/en\// : /^https:\/\/(www\.)?(microsoft|adobe|autodesk|jetbrains)\.com\//, p.id);
    assert.ok(p.source.importedAt, p.id);
    assert.equal(p.priceCents, null, `${p.id} must not carry an unverified price`);
    assert.equal(p.priceBasis, null, p.id);
    assert.equal(p.listPriceCents, null, p.id);
    assert.equal(p.sku, null, `${p.id}: SKUs come from the supplier catalogue`);
    assert.equal(p.region, null, p.id);
    assert.equal(p.availability.status, "unknown", p.id);
    assert.deepEqual(p.images, [], p.id); // artwork is drawn locally; no hot-linked or scraped images
    assert.ok(p.shortDescription && p.description && p.features.length > 0, p.id);
  }
});

test("nothing in the catalogue can be bought, so no product is ever sold without LicenseHub supply and price", async () => {
  const views = await repo.getProductsByIds(data.products.map((p) => p.id));
  assert.equal(views.length, data.products.length);
  assert.ok(views.every((v) => !toBasketProduct(v).purchasable));
  assert.deepEqual(await repo.getDeals(10), []); // no reductions without prices
});

test("search finds real products by name, publisher, category, subcategory and platform", async () => {
  const w11 = await names({ q: "Windows 11" });
  assert.ok(w11.includes("Windows 11 Home") && w11.includes("Windows 11 Pro") && w11.includes("Windows 11 Enterprise"));
  assert.ok((await names({ q: "Photoshop" })).includes("Adobe Photoshop"));
  assert.ok((await names({ q: "AutoCAD" })).includes("Autodesk AutoCAD"));
  assert.ok((await names({ q: "AutoCAD" })).includes("Autodesk AutoCAD LT"));
  assert.ok((await names({ q: "IntelliJ" })).includes("IntelliJ IDEA Ultimate"));
  assert.equal((await repo.queryProducts(q({ q: "JetBrains" }))).total, 11); // 10 IDE/tool listings + the All Products Pack
  assert.ok((await names({ q: "Microsoft 365" })).some((n) => n.startsWith("Microsoft 365")));
  assert.ok((await names({ q: "database" })).includes("DataGrip")); // subcategory name
  assert.deepEqual(await names({ q: "no-such-software" }), []);
});

test("filters: category, subcategory, publisher and platform narrow the listing; unsupported ones are dropped", async () => {
  const dev = await repo.queryProducts(q({ category: "developer-tools" }));
  assert.ok(dev.items.every((p) => p.category.slug === "developer-tools" && p.publisher.slug === "jetbrains"));
  assert.deepEqual(await names({ category: "developer-tools", subcategory: "database-tools" }), ["DataGrip"]);
  assert.equal((await repo.queryProducts(q({ subcategory: "ides", category: "design-creative" }))).query.subcategory, undefined); // wrong category, ignored
  assert.ok((await repo.queryProducts(q({ publisher: "autodesk" }))).items.every((p) => p.publisher.slug === "autodesk"));
  const linux = await repo.queryProducts(q({ platform: "Linux" }));
  assert.ok(linux.total > 0 && linux.items.every((p) => p.platforms.includes("Linux")));
  assert.equal((await repo.queryProducts(q({ platform: "Amiga" }))).query.platform, undefined);

  const facets = await repo.getFilterFacets();
  assert.deepEqual(facets.regions, []); // no region is known for any product, so the region filter is not offered
  assert.deepEqual(facets.types, ["subscription", "perpetual"]); // second-hand has no products, so it is not offered
  assert.ok(facets.platforms.includes("Windows") && facets.platforms.includes("macOS"));
});

test("every category and publisher entry is used, and the directories come from the data", async () => {
  const categories = await repo.getCategoryEntries();
  assert.deepEqual(categories.map((c) => c.slug), ["windows", "operating-systems", "productivity", "design-creative", "design-engineering", "developer-tools"]);
  assert.ok(categories.every((c) => c.productCount > 0));
  const publishers = await repo.getPublisherEntries();
  assert.equal(publishers.reduce((n, p) => n + p.productCount, 0), data.products.length);
});

test("families: only genuine variants share a family, and the card stands for the family", async () => {
  const families = new Map<string, Product[]>();
  for (const p of data.products) families.set(p.familyId, [...(families.get(p.familyId) ?? []), p]);
  const multi = [...families].filter(([, m]) => m.length > 1).map(([id, m]) => [id, m.length]);
  assert.deepEqual(multi, [["ms-windows-11-pro", 2], ["microsoft-365", 2], ["microsoft-365-business", 3], ["autocad", 2]]);

  const m365 = (await repo.resolveSlug("microsoft-365-personal"))!.product;
  assert.deepEqual(m365.variants.map((v) => v.name), ["Microsoft 365 Family"]);
  const picker = buildPicker(toVariantSummary(data.products.find((p) => p.id === m365.id)!), [m365, ...m365.variants].map((v) => ({ ...toVariantSummary(data.products.find((p) => p.id === v.id)!) })));
  assert.deepEqual(picker.map((g) => g.key), ["users"]);

  const cad = (await repo.resolveSlug("autodesk-autocad-annual"))!.product;
  assert.deepEqual(cad.variants.map((v) => v.variantLabel), ["Monthly subscription"]);

  const microsoft = await repo.queryProducts(q({ publisher: "microsoft" }));
  assert.equal(microsoft.items.filter((p) => p.familyId === "microsoft-365").length, 1);
  assert.equal(microsoft.items.find((p) => p.familyId === "microsoft-365")!.family!.count, 2);
});

test("product pages resolve for the real products, with publisher, category and honest price/availability", async () => {
  for (const [slug, name, publisher, category] of [
    ["windows-11-pro", "Windows 11 Pro", "Microsoft", "Windows"],
    ["microsoft-365-personal", "Microsoft 365 Personal", "Microsoft", "Productivity"],
    ["adobe-photoshop", "Adobe Photoshop", "Adobe", "Creative"],
    ["autodesk-autocad-annual", "Autodesk AutoCAD", "Autodesk", "Design & Engineering"],
    ["intellij-idea-ultimate", "IntelliJ IDEA Ultimate", "JetBrains", "Developer Tools"],
  ]) {
    const { product } = (await repo.resolveSlug(slug))!;
    assert.deepEqual([product.name, product.publisher.name, product.category.name], [name, publisher, category]);
    assert.equal(product.priceCents, null);
    assert.equal(product.availability.status, "unknown");
    assert.ok(product.description && product.features.length > 0);
  }
  assert.equal(await repo.resolveSlug("not-a-real-product"), null);
  const win = (await repo.resolveSlug("windows-11-pro"))!.product;
  assert.ok(win.requirements.some((r) => r.includes("TPM 2.0")));
  assert.deepEqual(win.relations.related.map((r) => r.name), ["Windows 11 Home", "Windows 11 Enterprise", "Windows 10 Pro"]);
});

test("real product ids work in the basket, wishlist and compare stores; the basket never sells them", async () => {
  const ids = ["ms-windows-11-pro", "adobe-photoshop", "autodesk-autocad-monthly"];
  assert.ok(ids.every((id) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(id)));
  const basket = ids.reduce((s, id) => addItem(s, id), parseBasket(null));
  const views = await repo.getProductsByIds(ids);
  const priced = priceBasket(basket, new Map(views.map((v) => [v.id, toBasketProduct(v)])));
  assert.equal(priced.lines.length, 3);
  assert.ok(priced.lines.every((l) => !l.product.purchasable)); // the UI blocks these lines from checkout
  assert.equal(addToWishlist(addToWishlist([], ids[0]), ids[1]).join(), "ms-windows-11-pro,adobe-photoshop");
  assert.equal(addToCompare([], ids[2]).join(), "autodesk-autocad-monthly");
  // The selected variant's own id survives: the monthly AutoCAD record is not the annual one.
  assert.equal(views[2].id, "autodesk-autocad-monthly");
  assert.equal(views[2].variantLabel, "Monthly subscription");
});

test("a LicenseHub-priced, in-stock record is purchasable; the same record without supply is not", async () => {
  const live = { ...data.products[1], priceCents: 19999, priceBasis: "licensehub" as const, availability: { status: "in-stock" as const, quantity: null, text: null, delivery: null } };
  const publisherOnly = { ...live, id: "ref-only", slug: "ref-only", priceBasis: "publisher-reference" as const };
  const small = createInMemoryRepository({ ...data, products: [live, publisherOnly] });
  const [a, b] = await small.getProductsByIds([live.id, publisherOnly.id]);
  assert.equal(toBasketProduct(a).purchasable, true);
  assert.equal(toBasketProduct(b).purchasable, false); // a publisher reference price is never a LicenseHub offer
  assert.equal(toBasketProduct(a).priceCents, 19999);
});

test("sorting by price keeps unpriced products last in both directions", async () => {
  const priced = { ...data.products[0], id: "priced", slug: "priced", name: "Zed priced", priceCents: 500, priceBasis: "licensehub" as const };
  const small = createInMemoryRepository({ ...data, products: [data.products[0], priced] });
  for (const sort of ["price-asc", "price-desc"] as const) {
    assert.equal((await small.queryProducts(q({ sort }))).items[0].id, "priced");
  }
});
