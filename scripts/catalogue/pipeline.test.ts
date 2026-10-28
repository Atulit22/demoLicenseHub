// Run with: npm run catalogue:test   (Node's built-in test runner; no extra dependencies)
// Uses only the TEST FIXTURE files in fixtures/catalogue. Nothing here is real catalogue data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCsvRows } from "./parsers/csv.ts";
import { parseHtml } from "./parsers/html.ts";
import { parseSource, parseText } from "./parsers/index.ts";
import { parseXml } from "./parsers/xml.ts";
import { parseRegion, parseTerm } from "./normalize.ts";
import { runPipeline } from "./pipeline.ts";
import { validateCatalogue, validateProduct } from "./validate.ts";
import { parsePrice, slugify } from "./util.ts";

const fixture = (name: string) => fileURLToPath(new URL(`../../fixtures/catalogue/${name}`, import.meta.url));
const NOW = "2030-01-01T00:00:00.000Z";
const ctx = { website: "TEST FIXTURE", imagesAuthorized: false, mapping: {}, priceBasis: "net" as const, now: NOW };

function run(file: string, authorized = false) {
  const { format, parsed } = parseSource(fixture(file), "auto");
  return runPipeline({ parsed, format, sourcePath: file, ctx: { ...ctx, imagesAuthorized: authorized } });
}

test("price conversion to integer cents", () => {
  const cases: [unknown, number | null][] = [
    ["24.99", 2499], ["€24,99", 2499], ["1.299,00", 129900], ["1,299.00", 129900], ["1,299", 129900],
    ["24.99 EUR", 2499], [59.9, 5990], ["0,5", 50], ["free", null], ["-3", null], ["", null],
  ];
  for (const [input, cents] of cases) assert.equal(parsePrice(input).cents, cents, String(input));
  assert.equal(parsePrice("£10").currency, "GBP");
});

test("slug generation", () => {
  assert.equal(slugify("Windows 11 Pro — 1 PC (Lifetime)"), "windows-11-pro-1-pc-lifetime");
  assert.equal(slugify("Äpfel & Birnen"), "apfel-and-birnen");
  assert.equal(slugify("  --  "), "");
});

test("licence term, region parsing", () => {
  assert.deepEqual(parseTerm("Lifetime"), { type: "perpetual", months: null, known: true });
  assert.equal(parseTerm("2 years").months, 24);
  assert.equal(parseTerm("12 months").months, 12);
  assert.equal(parseTerm("soon").known, false);
  assert.equal(parseRegion("Worldwide"), "WW");
  assert.equal(parseRegion("Europe"), "EU");
  assert.equal(parseRegion("Narnia"), null);
});

test("JSON fixture: import, duplicates, invalid, distinct device counts", () => {
  const { catalogue, report } = run("sample-products.json");
  assert.equal(report.recordsDiscovered, 5);
  assert.equal(report.recordsImported, 4); // fx-001, fx-002 and the two variants of the schema.org record
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.duplicates[0].samePrice, false);
  assert.equal(report.invalid.length, 1);
  assert.deepEqual(report.invalid[0].issues.filter((i) => i.level === "error").map((i) => i.code).sort(), ["category-missing", "publisher-missing"]);
  assert.equal(report.missing.categories, 1);
  assert.equal(report.missing.publishers, 1);

  const one = catalogue.products.find((p) => p.source.id === "fx-001")!;
  const three = catalogue.products.find((p) => p.source.id === "fx-002")!;
  assert.notEqual(one.id, three.id);
  assert.notEqual(one.slug, three.slug);
  assert.equal(one.licence.devices, 1);
  assert.equal(three.licence.devices, 3);
  assert.equal(one.priceCents, 2499);
  assert.equal(one.listPriceCents, 4999);
  assert.equal(one.discountPercent, 50);
  assert.equal(one.currency, "EUR");
  assert.equal(one.licence.type, "perpetual");
  assert.equal(one.licence.termMonths, null);
  assert.equal(one.region.code, "WW");
  assert.deepEqual(one.platform.os, ["Fixture OS 11", "Fixture OS 12"]);
  assert.deepEqual(one.features.length, 3);
  assert.equal(one.description, "TEST FIXTURE long description.\nSecond paragraph.");
  assert.deepEqual(one.specifications, { "Fixture RAM": "4 GB", "Fixture disk": "3 GB" });
  assert.equal(one.availability.status, "in-stock");
  assert.equal(three.availability.status, "out-of-stock");
  assert.ok(one.badges.includes("Sale"));
  assert.equal(one.source.website, "TEST FIXTURE");
  assert.equal(one.source.importedAt, NOW);
  assert.equal(one.familyId, one.id); // standalone product: its own family
  assert.equal(one.variantLabel, null);
  assert.equal(one.source.url, "https://example.test/products/fixture-office-suite-1pc");
});

test("category path, subcategory, publishers derived from products only", () => {
  const { catalogue } = run("sample-products.json");
  const office = catalogue.categories.find((c) => c.slug === "fixture-office")!;
  assert.deepEqual(office.subcategories, [{ slug: "fixture-word-processing", name: "Fixture Word Processing" }]);
  assert.equal(office.productCount, 2);
  assert.deepEqual(catalogue.publishers.map((p) => p.slug).sort(), ["test-fixture-publisher", "test-fixture-shield-labs"]);
  assert.deepEqual(validateCatalogue(catalogue), []);
});

test("images: primary + gallery, rights default to unverified, authorised on request", () => {
  const { catalogue, report } = run("sample-products.json");
  const one = catalogue.products.find((p) => p.source.id === "fx-001")!;
  assert.deepEqual(one.images.map((i) => i.role), ["primary", "gallery", "gallery"]);
  assert.ok(one.images.every((i) => i.rights === "unverified"));
  assert.equal(report.imagesNeedingAuthorisation.length, 4);
  const approved = run("sample-products.json", true);
  assert.equal(approved.report.imagesNeedingAuthorisation.length, 0);
  assert.ok(approved.catalogue.products.flatMap((p) => p.images).every((i) => i.rights === "authorized"));
});

test("schema.org record: nested brand, image array, each offer becomes its own family member", () => {
  const { catalogue, report } = run("sample-products.json");
  const [a, b] = ["FX-SEC-1Y1D", "FX-SEC-2Y5D"].map((sku) => catalogue.products.find((p) => p.sku === sku)!);
  assert.ok(a && b);
  assert.equal(a.publisher, "test-fixture-shield-labs");
  assert.equal(a.familyId, b.familyId);
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.slug, b.slug);
  assert.deepEqual([a.priceCents, b.priceCents], [129900, 249950]);
  assert.deepEqual([a.licence.termMonths, b.licence.termMonths], [12, 24]);
  assert.deepEqual([a.licence.devices, b.licence.devices], [1, 5]); // read from the offer names, flagged for review
  assert.deepEqual([a.availability.status, b.availability.status], ["in-stock", "out-of-stock"]);
  assert.deepEqual(a.images.map((i) => i.role), ["primary", "gallery"]); // inherited from the parent record
  assert.equal(a.variantLabel, "1 device · 1 year");
  assert.equal(b.variantLabel, "5 devices · 2 years");
  assert.equal(report.productsWithVariants, 2);
  assert.deepEqual(validateCatalogue(catalogue), []); // shared artwork inside a family is not flagged
});

test("CSV fixture: delimiter, quoting, EU decimals, rejected row", () => {
  const { catalogue, report } = run("sample-products.csv");
  assert.equal(report.recordsDiscovered, 3);
  assert.equal(report.recordsImported, 2);
  assert.equal(report.invalid.length, 1);
  assert.equal(report.invalid[0].issues[0].code, "price-invalid");
  const vault = catalogue.products.find((p) => p.name === "TEST FIXTURE Vault Backup")!;
  assert.equal(vault.priceCents, 123456);
  assert.equal(vault.description, 'TEST FIXTURE; description with "quotes" and a semicolon');
  assert.equal(vault.licence.type, "subscription");
  assert.equal(vault.licence.termMonths, 12);
  assert.equal(vault.licence.devices, 5);
  assert.equal(vault.region.code, "EU");
  const lite = catalogue.products.find((p) => p.name.endsWith("Lite"))!;
  assert.equal(lite.listPriceCents, 2990);
  assert.equal(lite.images.length, 0);
  assert.equal(report.missing.images, 1);
  assert.equal(report.missing.descriptions, 1);
  assert.deepEqual(report.productsWithoutImages, [lite.slug]);
});

test("same input gives identical output (stable ids and slugs)", () => {
  const strip = (r: ReturnType<typeof run>) => JSON.stringify(r.catalogue);
  assert.equal(strip(run("sample-products.json")), strip(run("sample-products.json")));
});

test("slug collision between distinct products gets a suffix", () => {
  const rows = [
    { name: "Same Name", brand: "B", category: "C", price: "1", duration: "1 year", devices: "1" },
    { name: "Same Name", brand: "B", category: "C", price: "2", duration: "2 years", devices: "1" },
  ];
  const parsed = parseText("json", JSON.stringify(rows), "inline.json");
  const { catalogue } = runPipeline({ parsed, format: "json", sourcePath: "inline.json", ctx });
  assert.equal(catalogue.products.length, 2);
  assert.notEqual(catalogue.products[0].slug, catalogue.products[1].slug);
});

test("validator rejects malformed products", () => {
  const { catalogue } = run("sample-products.json");
  const good = catalogue.products[0];
  assert.equal(validateProduct(good).filter((i) => i.level === "error").length, 0);
  const bad = { ...good, slug: "Bad Slug!", priceCents: 12.5, source: { ...good.source, url: "ftp://x" }, images: [{ ...good.images[0], url: "nope" }] };
  const codes = validateProduct(bad).map((i) => i.code);
  for (const c of ["slug-invalid", "price-invalid", "source-url-invalid", "image-url-invalid"]) assert.ok(codes.includes(c), c);
  const broken = validateCatalogue({ products: [good, { ...good, id: good.id }], categories: [], publishers: [] });
  assert.ok(broken.flatMap((r) => r.issues).some((i) => i.code === "id-duplicate"));
});

test("parsers: csv edge cases, xml feed, saved html page", () => {
  assert.deepEqual(parseCsvRows('a,b\r\n"x,1","y""z"\r\n'), [["a", "b"], ["x,1", 'y"z']]);

  const xml = `<?xml version="1.0"?><rss xmlns:g="http://base.google.com/ns/1.0"><channel><title>Feed</title>
    <item><g:id>1</g:id><title>TEST FIXTURE XML A</title><g:price>10.00 EUR</g:price><g:brand>Test Fixture Publisher</g:brand><g:product_type>Fixture &gt; Sub</g:product_type><g:additional_image_link>https://example.test/a.png</g:additional_image_link><g:additional_image_link>https://example.test/b.png</g:additional_image_link></item>
    <item><g:id>2</g:id><title><![CDATA[TEST FIXTURE XML B]]></title><g:price>12.00 EUR</g:price><g:brand>Test Fixture Publisher</g:brand><g:product_type>Fixture</g:product_type></item>
    </channel></rss>`;
  const x = runPipeline({ parsed: parseXml(xml, "feed.xml"), format: "xml", sourcePath: "feed.xml", ctx });
  assert.equal(x.report.recordsImported, 2);
  assert.equal(x.catalogue.products[0].priceCents, 1000);
  assert.deepEqual(x.catalogue.products[0].images.map((i) => i.role), ["primary", "gallery"]);

  const html = `<html><head><link rel="canonical" href="https://example.test/p/page"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"TEST FIXTURE Page Product","brand":{"name":"Test Fixture Publisher"},"category":"Fixture","image":"/img/p.png","offers":{"@type":"Offer","price":"5.00","priceCurrency":"EUR"}}</script></head></html>`;
  const h = runPipeline({ parsed: parseHtml(html, "page.html"), format: "html", sourcePath: "page.html", ctx });
  const p = h.catalogue.products[0];
  assert.equal(p.priceCents, 500);
  assert.equal(p.source.url, "https://example.test/p/page");
  assert.equal(p.images[0].url, "https://example.test/img/p.png"); // relative URL resolved against the page URL
});

test("xlsx reports a clear not-implemented error instead of failing silently", () => {
  const out = parseText("xlsx", "", "export.xlsx");
  assert.equal(out.records.length, 0);
  assert.match(out.issues[0].message, /not implemented/);
});

test("non-EUR currency is rejected, never converted", () => {
  const parsed = parseText("json", JSON.stringify([{ name: "X", brand: "B", category: "C", price: "$10.00" }]), "usd.json");
  const { report } = runPipeline({ parsed, format: "json", sourcePath: "usd.json", ctx });
  assert.equal(report.recordsImported, 0);
  assert.equal(report.invalid[0].issues.some((i) => i.code === "currency-unsupported"), true);
});

test("fixtures are labelled as test data", () => {
  assert.match(readFileSync(fixture("sample-products.json"), "utf8"), /TEST FIXTURE DATA/);
  assert.match(readFileSync(fixture("README.md"), "utf8"), /TEST FIXTURE DATA/);
});
