// Fixtures for the commerce tests. Everything here is synthetic test data (names, prices, keys) used only
// to exercise rules against records that are explicitly built to be sellable. It is never imported by
// application code, and none of it resembles the reference catalogue.

import type { Cart } from "./cart";
import type { CommerceVariant } from "./variant";
import type { AddressInput } from "./validation";
import type { TaxConfig } from "./tax";

export const NOW = new Date("2030-01-15T10:00:00.000Z");
export const TEST_KEY = Buffer.alloc(32, 7);

/** A variant that passes every orderability rule. Override fields to break one rule at a time. */
export function sellable(o: Partial<CommerceVariant> = {}): CommerceVariant {
  return {
    id: "var-1",
    familyId: "fam-1",
    slug: "test-product",
    sku: "TEST-SKU-1",
    name: "Test Product",
    variantLabel: "1 device",
    publisherName: "Test Publisher",
    categorySlug: "test-category",
    licenceType: "perpetual",
    termMonths: null,
    devices: 1,
    users: 1,
    region: "EU",
    platforms: ["Windows"],
    taxClass: "standard",
    status: "active",
    origin: "commercial",
    availability: "in_stock",
    stockQuantity: null,
    resaleAuthorised: true,
    price: { currency: "EUR", referencePriceCents: null, sellingPriceCents: 10_000, listPriceCents: null, priceBasis: "licensehub", taxInclusive: false },
    ...o,
  };
}

export const withPrice = (cents: number, o: Partial<NonNullable<CommerceVariant["price"]>> = {}): NonNullable<CommerceVariant["price"]> => ({
  currency: "EUR",
  referencePriceCents: null,
  sellingPriceCents: cents,
  listPriceCents: null,
  priceBasis: "licensehub",
  taxInclusive: false,
  ...o,
});

export const lookupOf = (...vs: CommerceVariant[]) => (id: string) => vs.find((v) => v.id === id) ?? null;

export const ADDRESS: AddressInput = { name: "Test Customer", company: null, line1: "1 Test Street", line2: null, city: "Testville", region: null, postalCode: "T1 1TT", countryCode: "XX", vatId: null };

/** Tax rules for a made-up country "XX". Not any real country's rates. */
export const TAX: TaxConfig = { rules: [{ id: "test-xx-standard", country: "XX", taxClass: "standard", rateBps: 2500 }, { id: "test-xx-zero", country: "XX", taxClass: "zero", rateBps: 0 }] };

export const cartOf = (...items: Array<{ variantId: string; quantity: number; unitPriceCents: number }>): Cart => ({
  id: "cart-1",
  currency: "EUR",
  items: items.map((i) => ({ ...i, currency: "EUR", priceBasis: "licensehub" as const, priceSnapshotAt: NOW })),
});
