// Product lifecycle, variants and the three prices, tested against synthetic sellable records AND the real
// reference catalogue (which must stay non-orderable whatever the commerce switch says).

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadApprovedCatalogue } from "@/lib/catalogue/approved";
import { APPROVED_DIR } from "@/lib/catalogue/approved";
import { planCatalogueSync } from "./catalogueSync";
import { resaleAuthorised, validateMapping } from "./supplier";
import { costAt, margin, orderability, priceState, type CommerceVariant } from "./variant";
import { sellable, withPrice } from "./testkit";

test("a fully commercial, active, priced, in-stock, authorised variant is orderable at the server's price", () => {
  const o = orderability(sellable(), true);
  assert.deepEqual(o.orderable && [o.unitPriceCents, o.currency], [10_000, "EUR"]);
});

test("each missing condition blocks ordering, and the first failing rule is reported", () => {
  const cases: Array<[Partial<CommerceVariant>, string]> = [
    [{ status: "draft" }, "not_active"],
    [{ status: "pending_review" }, "not_active"],
    [{ status: "inactive" }, "not_active"],
    [{ status: "discontinued" }, "not_active"],
    [{ origin: "reference" }, "reference_only"],
    [{ resaleAuthorised: false }, "resale_not_authorised"],
    [{ price: null }, "no_selling_price"],
    [{ price: withPrice(0, { sellingPriceCents: null, priceBasis: null, referencePriceCents: 5_000 }) }, "no_selling_price"],
    [{ price: withPrice(5_000, { priceBasis: "publisher_reference" }) }, "not_a_licensehub_price"],
    [{ availability: "out_of_stock" }, "out_of_stock"],
    [{ stockQuantity: 0 }, "out_of_stock"],
    [{ availability: "unavailable" }, "unavailable"],
    [{ availability: "unknown" }, "unavailable"],
  ];
  for (const [override, reason] of cases) {
    const o = orderability(sellable(override), true);
    assert.deepEqual(o, { orderable: false, reason }, JSON.stringify(override));
  }
  assert.deepEqual(orderability(sellable(), false), { orderable: false, reason: "commerce_disabled" }); // the master switch beats everything
});

test("low stock can be ordered; tracked stock above zero can be ordered", () => {
  assert.equal(orderability(sellable({ availability: "low_stock" }), true).orderable, true);
  assert.equal(orderability(sellable({ stockQuantity: 3 }), true).orderable, true);
});

test("price states distinguish unpriced, reference-only and priced", () => {
  assert.equal(priceState(null), "unpriced");
  assert.equal(priceState(withPrice(0, { sellingPriceCents: null, priceBasis: null })), "unpriced");
  assert.equal(priceState(withPrice(0, { sellingPriceCents: null, priceBasis: null, referencePriceCents: 9_900 })), "reference-only");
  assert.equal(priceState(withPrice(5_000)), "priced");
  // A publisher price in the selling-price slot is never "priced": it only counts if it is the reference price.
  assert.equal(priceState(withPrice(5_000, { priceBasis: "publisher_reference" })), "unpriced");
  assert.equal(priceState(withPrice(5_000, { priceBasis: "publisher_reference", referencePriceCents: 5_000 })), "reference-only");
});

test("margin exists only when selling price and supplier cost are both known, comparable and tax-exclusive", () => {
  assert.deepEqual(margin(withPrice(10_000), { costCents: 7_000, currency: "EUR" }), { marginCents: 3_000, marginBps: 3000 });
  assert.equal(margin(withPrice(10_000), null), null); // no cost: no margin, never a made-up one
  assert.equal(margin(null, { costCents: 7_000, currency: "EUR" }), null);
  assert.equal(margin(withPrice(10_000), { costCents: 7_000, currency: "USD" }), null);
  assert.equal(margin(withPrice(10_000, { taxInclusive: true }), { costCents: 7_000, currency: "EUR" }), null);
  assert.equal(margin(withPrice(10_000, { priceBasis: "publisher_reference" }), { costCents: 7_000, currency: "EUR" }), null); // a reference price is not revenue
  assert.deepEqual(margin(withPrice(5_000), { costCents: 6_000, currency: "EUR" }), { marginCents: -1_000, marginBps: -2000 }); // a loss is reported as one
});

test("supplier cost history: the cost in force at a date is the latest one not after it", () => {
  const history = [{ validFrom: new Date("2030-01-01"), costCents: 100 }, { validFrom: new Date("2030-03-01"), costCents: 120 }];
  assert.equal(costAt(history, new Date("2029-12-31")), null);
  assert.equal(costAt(history, new Date("2030-02-01"))?.costCents, 100);
  assert.equal(costAt(history, new Date("2030-03-01"))?.costCents, 120);
});

test("resale is authorised only through a mapped product of an active supplier with a confirmed agreement", () => {
  const supplier = { id: "s1", type: "distributor" as const, agreementConfirmed: true, active: true };
  const mapped = { supplierId: "s1", supplierSku: "SUP-1", variantId: "v1", mappingStatus: "mapped" as const };
  assert.equal(resaleAuthorised("v1", [], []), false); // today: no suppliers, nothing authorised
  assert.equal(resaleAuthorised("v1", [mapped], [supplier]), true);
  assert.equal(resaleAuthorised("v1", [mapped], [{ ...supplier, agreementConfirmed: false }]), false);
  assert.equal(resaleAuthorised("v1", [mapped], [{ ...supplier, active: false }]), false);
  assert.equal(resaleAuthorised("v1", [{ ...mapped, mappingStatus: "unmapped" }], [supplier]), false);
  assert.equal(resaleAuthorised("v2", [mapped], [supplier]), false);
  assert.deepEqual(validateMapping({ ...mapped, variantId: null }), ["a mapped supplier product needs a variant"]);
  assert.deepEqual(validateMapping({ ...mapped, supplierSku: " " }), ["supplier SKU is required"]);
});

// ---------- the real reference catalogue ----------

const catalogue = loadApprovedCatalogue(APPROVED_DIR)!;
const plan = planCatalogueSync(catalogue);

test("every reference product is planned as reference, inactive, unknown availability, with no commercial data", () => {
  assert.equal(plan.variants.length, catalogue.products.length);
  for (const v of plan.variants) {
    assert.equal(v.origin, "reference");
    assert.equal(v.status, "inactive");
    assert.equal(v.availability, "unknown");
    assert.equal(v.stockQuantity, null);
    assert.equal(v.sku, null);
    assert.equal(v.taxClass, "unknown");
    assert.ok(v.sourceUrl && v.sourceName && v.sourceImportedAt, `${v.slug} keeps its provenance`);
  }
  assert.ok(!("price" in plan.variants[0]) && !("sellingPriceCents" in plan.variants[0])); // the plan has no price rows at all
});

test("variants keep their family relationships and unique stable ids", () => {
  const ids = new Set(plan.variants.map((v) => v.catalogueProductId));
  assert.equal(ids.size, plan.variants.length);
  const byFamily = Map.groupBy(plan.variants, (v) => v.catalogueFamilyId);
  assert.equal(byFamily.get("microsoft-365")?.length, 2);
  assert.equal(byFamily.get("autocad")?.length, 2);
  assert.equal(plan.families.length, byFamily.size);
  assert.ok(plan.variants.every((v) => byFamily.has(v.catalogueFamilyId)));
  const monthly = plan.variants.find((v) => v.catalogueProductId === "autodesk-autocad-monthly")!;
  assert.deepEqual([monthly.termMonths, monthly.variantLabel], [1, "Monthly subscription"]); // the variant picker's data survives the mapping
});

test("even with the commerce switch on, no reference product can be ordered", () => {
  for (const v of plan.variants) {
    const asCommerce: CommerceVariant = {
      id: v.catalogueProductId, familyId: v.catalogueFamilyId, slug: v.slug, sku: v.sku, name: v.name, variantLabel: v.variantLabel, publisherName: v.publisherSlug, categorySlug: v.categorySlug,
      licenceType: v.licenceType, termMonths: v.termMonths, devices: v.devices, users: v.users, region: v.region, platforms: v.platforms, taxClass: v.taxClass,
      status: v.status, origin: v.origin, availability: v.availability, stockQuantity: v.stockQuantity, resaleAuthorised: false, price: null,
    };
    const o = orderability(asCommerce, true);
    assert.equal(o.orderable, false);
  }
});

test("a reference record promoted by mistake to active still cannot be ordered while it is reference-origin or unpriced", () => {
  const promoted = sellable({ status: "active", origin: "reference" });
  assert.deepEqual(orderability(promoted, true), { orderable: false, reason: "reference_only" });
  assert.deepEqual(orderability(sellable({ price: null }), true), { orderable: false, reason: "no_selling_price" });
});
