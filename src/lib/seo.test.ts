import assert from "node:assert/strict";
import { test } from "node:test";
import { isOffered, jsonLdString, productJsonLd, type ProductJsonLdInput } from "./seo";

const base: ProductJsonLdInput = {
  name: "Acrobat Pro",
  slug: "adobe-acrobat-pro",
  sku: "ACR-1",
  description: "PDF software",
  priceCents: 12900,
  priceBasis: "licensehub",
  image: null,
  publisher: { name: "Adobe" },
  availability: { status: "in-stock" },
};

test("a Tresbizz-priced, in-stock product gets an Offer stating the price excluding VAT", () => {
  const ld = productJsonLd(base, "https://shop.example.test/") as { offers?: { price: string; priceSpecification: { valueAddedTaxIncluded: boolean }; availability: string }; url: string };
  assert.equal(ld.url, "https://shop.example.test/products/adobe-acrobat-pro");
  assert.equal(ld.offers?.price, "129.00");
  assert.equal(ld.offers?.priceSpecification.valueAddedTaxIncluded, false);
  assert.equal(ld.offers?.availability, "https://schema.org/InStock");
});

test("a reference product, an unpriced product or an out-of-stock product gets no Offer", () => {
  assert.equal(isOffered({ ...base, priceBasis: "publisher-reference" }), false);
  assert.equal(isOffered({ ...base, priceCents: null }), false);
  assert.equal(isOffered({ ...base, priceCents: 0 }), false);
  for (const status of ["out-of-stock", "unavailable", "unknown"]) assert.equal(isOffered({ ...base, availability: { status } }), false, status);
  assert.equal("offers" in productJsonLd({ ...base, priceBasis: "publisher-reference" }, null), false);
});

test("low stock is described as limited availability", () => {
  const ld = productJsonLd({ ...base, availability: { status: "low-stock" } }, null) as { offers: { availability: string } };
  assert.equal(ld.offers.availability, "https://schema.org/LimitedAvailability");
});

test("jsonLdString cannot close the script tag or break out of it", () => {
  const s = jsonLdString(productJsonLd({ ...base, name: "</script><script>alert(1)</script>", description: "a" + String.fromCharCode(0x2028) + "b" }, null));
  assert.ok(!s.includes("<"), "no raw <");
  assert.ok(!s.includes(String.fromCharCode(0x2028)));
  assert.equal((JSON.parse(s) as { name: string }).name, "</script><script>alert(1)</script>", "the data itself is unchanged");
});

import { breadcrumbJsonLd, listingSeo, metaDescription, organizationJsonLd, websiteJsonLd } from "./seo";

test("metaDescription collapses whitespace, cuts at a word and never exceeds the limit", () => {
  assert.equal(metaDescription("  A   short\n text "), "A short text");
  assert.equal(metaDescription(null), undefined);
  assert.equal(metaDescription("   "), undefined);
  const long = "Creative Cloud Pro is the all-apps plan that bundles creative applications, among them Photoshop, Illustrator, InDesign and Premiere Pro, with cloud storage.";
  const d = metaDescription(long, 100) as string;
  assert.ok(d.length <= 100, `${d.length}`);
  assert.ok(d.endsWith("…"));
  assert.ok(!d.slice(0, -1).endsWith(" "));
  assert.ok(long.startsWith(d.slice(0, -1)), "a prefix of the original, cut at a word boundary");
});

test("breadcrumbs: absolute item URLs, 1-based positions, none without a site URL", () => {
  const ld = breadcrumbJsonLd([{ name: "Home", path: "/" }, { name: "Office", path: "/products?category=office" }], "https://shop.example.test/") as { itemListElement: { position: number; item: string }[] };
  assert.deepEqual(ld.itemListElement.map((e) => e.position), [1, 2]);
  assert.equal(ld.itemListElement[1].item, "https://shop.example.test/products?category=office");
  assert.equal(breadcrumbJsonLd([{ name: "Home", path: "/" }], null), null);
});

test("Organization states only what the owner supplied; WebSite points its search at the real catalogue search", () => {
  const bare = organizationJsonLd({ name: "Tresbizz" }, "https://shop.example.test") as Record<string, unknown>;
  assert.deepEqual(Object.keys(bare).sort(), ["@context", "@type", "name", "url"]);
  const full = organizationJsonLd({ name: "Tresbizz", legalName: "Tresbizz Ltd", email: "help@example.test" }, "https://shop.example.test") as Record<string, unknown>;
  assert.equal(full.legalName, "Tresbizz Ltd");
  assert.equal((full.contactPoint as { email: string }).email, "help@example.test");
  assert.equal(organizationJsonLd({ name: "x" }, null), null);
  const site = websiteJsonLd("Tresbizz", "https://shop.example.test") as { potentialAction: { target: { urlTemplate: string } } };
  assert.equal(site.potentialAction.target.urlTemplate, "https://shop.example.test/products?q={search_term_string}");
});

test("listing rules: landing pages are indexable and self-canonical; search, filters and sorts are noindex and canonical to the landing page", () => {
  assert.deepEqual(listingSeo("/products", {}), { canonical: "/products", index: true });
  assert.deepEqual(listingSeo("/products", { category: "office", sort: "featured" }), { canonical: "/products?category=office", index: true });
  assert.deepEqual(listingSeo("/products", { category: "office", page: 3 }), { canonical: "/products?category=office&page=3", index: true });
  assert.deepEqual(listingSeo("/products", { category: "office", page: 1 }), { canonical: "/products?category=office", index: true });
  assert.deepEqual(listingSeo("/products", { category: "office", sort: "price-asc" }), { canonical: "/products?category=office", index: false });
  assert.deepEqual(listingSeo("/products", { q: "adobe" }), { canonical: "/products", index: false });
  assert.deepEqual(listingSeo("/products", { category: "office", platform: "Windows" }), { canonical: "/products?category=office", index: false });
  assert.deepEqual(listingSeo("/publishers/adobe", { sort: "name-asc" }), { canonical: "/publishers/adobe", index: false });
});
