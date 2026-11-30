// What the public catalogue views may carry (audit A6). The storefront's view types cross to the browser, so a new internal column on
// `Product` must never reach them by accident: the key lists below are an allow-list, and a test fails when a key is added or removed
// without someone deciding that it is safe to publish.

import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_RELATIONS, type Product } from "@/types/catalogue";
import { toDetail, toView, type Directories } from "./views";

const SENTINEL = "INTERNAL-SENTINEL-7f3a";

const dirs: Directories = {
  publisher: (slug) => ({ slug, name: "Pub", description: "" }),
  category: (slug) => ({ slug, name: "Cat", description: "" }),
};

const internal: Product = {
  id: "p1", familyId: "p1", slug: "p-1", slugAliases: [`${SENTINEL}-alias`], sku: "SKU-1", name: "Product", variantLabel: null,
  publisher: "pub", category: "cat", subcategory: null, platforms: [], architecture: null, edition: null, kind: "licence",
  provenance: { fields: { price: SENTINEL } } as never, shortDescription: "short", description: "long", features: [], included: [],
  requirements: { general: [], minimum: [], recommended: [] }, activation: null, licenceType: "perpetual", termMonths: null, region: "EU", regionNote: null,
  devices: 1, users: 1, priceCents: 1000, priceBasis: "licensehub", listPriceCents: null, grossPriceCents: 9999123, vatClass: "unknown", currency: "EUR",
  availability: { status: "in-stock", quantity: 42, text: SENTINEL, delivery: null }, featured: false, badges: [], relations: NO_RELATIONS,
  images: [{ url: `https://supplier.example/${SENTINEL}.png`, localPath: "/catalogue/a.webp", alt: "a", role: "primary", rights: "authorized", rightsRef: SENTINEL }],
  source: { name: SENTINEL, id: SENTINEL, url: `https://supplier.example/${SENTINEL}`, importedAt: null },
};

const VIEW_KEYS = [
  "architecture", "availability", "category", "description", "devices", "edition", "family", "familyId", "featured", "id", "image", "kind", "licenceType",
  "listPriceCents", "name", "platforms", "priceBasis", "priceCents", "publisher", "region", "sku", "slug", "subcategory", "termMonths", "users", "variantLabel",
];

test("the card view carries exactly the allow-listed keys and none of the internal record", () => {
  const view = toView(internal, dirs);
  assert.deepEqual(Object.keys(view).sort(), VIEW_KEYS);
  const json = JSON.stringify(view);
  assert.deepEqual(view.availability, { status: "in-stock", quantity: null, text: null, delivery: null }, "no unit count and no source wording");
  for (const leaked of [SENTINEL, "grossPriceCents", "9999123", "provenance", "rightsRef", "supplier.example", "slugAliases", "importedAt"]) {
    assert.equal(json.includes(leaked), false, `${leaked} must not reach the card view`);
  }
});

test("the detail view adds only descriptive fields, never provenance, source or raw image records", () => {
  const detail = toDetail(internal, dirs, { variants: [], relations: { related: [], recommended: [], bundle: [], upgrade: [] } as never, suggestions: [] as never });
  const extra = Object.keys(detail).filter((k) => !VIEW_KEYS.includes(k)).sort();
  assert.deepEqual(extra, ["activation", "features", "gallery", "included", "regionNote", "relations", "requirements", "shortDescription", "suggestions", "variants", "vatClass"]);
  const json = JSON.stringify(detail);
  for (const leaked of [SENTINEL, "grossPriceCents", "9999123", "provenance", "rightsRef", "supplier.example", "slugAliases"]) {
    assert.equal(json.includes(leaked), false, `${leaked} must not reach the detail view`);
  }
});
