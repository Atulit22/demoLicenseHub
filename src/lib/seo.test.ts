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
