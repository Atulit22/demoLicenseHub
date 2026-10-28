// The commercial view of a purchasable item, and the one rule for "can this be ordered".
//
// Three different prices exist and are never mixed:
//   referencePriceCents  the publisher's published price: information, never charged
//   sellingPriceCents    LicenseHub's price: the only price an order may use (priceBasis "licensehub")
//   supplier cost        what LicenseHub pays; held per supplier product (not on this record)
// Margin is computed from a selling price and a cost when, and only when, both are known.

import type { Currency } from "./money";
import type { CatalogueOrigin, ProductStatus } from "./status";

export type PriceBasis = "licensehub" | "publisher_reference";
export type Availability = "in_stock" | "low_stock" | "out_of_stock" | "unavailable" | "unknown";
export type TaxClass = "standard" | "reduced" | "zero" | "exempt" | "unknown";

export interface PriceSet {
  currency: Currency;
  referencePriceCents: number | null;
  sellingPriceCents: number | null;
  /** LicenseHub's own "was" price for a genuine reduction. Null otherwise. */
  listPriceCents: number | null;
  /** Whose price `sellingPriceCents` is. Null exactly when there is no selling price. */
  priceBasis: PriceBasis | null;
  /** The amounts include tax as published. LicenseHub's tax rules decide what that means. */
  taxInclusive: boolean;
}

export interface CommerceVariant {
  id: string;
  familyId: string;
  slug: string;
  sku: string | null;
  name: string;
  variantLabel: string | null;
  publisherName: string;
  categorySlug: string;
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  devices: number | null;
  users: number | null;
  region: string | null;
  platforms: string[];
  taxClass: TaxClass;
  status: ProductStatus;
  origin: CatalogueOrigin;
  availability: Availability;
  /** Units on hand when tracked; null = not tracked. */
  stockQuantity: number | null;
  /** A supplier agreement that lets LicenseHub resell this item is on file. */
  resaleAuthorised: boolean;
  price: PriceSet | null;
}

export type PriceState = "unpriced" | "reference-only" | "priced";

export function priceState(price: PriceSet | null): PriceState {
  if (!price) return "unpriced";
  if (price.sellingPriceCents !== null && price.priceBasis === "licensehub") return "priced";
  return price.referencePriceCents !== null ? "reference-only" : "unpriced";
}

export type NotOrderableReason =
  | "commerce_disabled"
  | "not_active"
  | "reference_only"
  | "resale_not_authorised"
  | "no_selling_price"
  | "not_a_licensehub_price"
  | "unavailable"
  | "out_of_stock";

export type Orderability =
  | { orderable: true; unitPriceCents: number; currency: Currency; taxInclusive: boolean }
  | { orderable: false; reason: NotOrderableReason };

/**
 * The single server-side rule. Every condition must hold; the first one that does not is reported.
 * The storefront's "can add to basket" check is a UI convenience that cannot see status, origin or supplier
 * agreements; this function is the authority and is applied again on every cart and order operation.
 */
export function orderability(v: CommerceVariant, commerceEnabled: boolean): Orderability {
  const no = (reason: NotOrderableReason): Orderability => ({ orderable: false, reason });
  if (!commerceEnabled) return no("commerce_disabled");
  if (v.status !== "active") return no("not_active");
  if (v.origin !== "commercial") return no("reference_only");
  if (!v.resaleAuthorised) return no("resale_not_authorised");
  const p = v.price;
  if (!p || p.sellingPriceCents === null) return no("no_selling_price");
  if (p.priceBasis !== "licensehub") return no("not_a_licensehub_price");
  if (v.availability === "out_of_stock" || (v.stockQuantity !== null && v.stockQuantity <= 0)) return no("out_of_stock");
  if (v.availability !== "in_stock" && v.availability !== "low_stock") return no("unavailable");
  return { orderable: true, unitPriceCents: p.sellingPriceCents, currency: p.currency, taxInclusive: p.taxInclusive };
}

export interface Margin {
  marginCents: number;
  /** Margin as basis points of the selling price. */
  marginBps: number;
}

/** Null unless both amounts are known, in the same currency, and the selling price is tax-exclusive. */
export function margin(price: PriceSet | null, supplierCost: { costCents: number; currency: Currency } | null): Margin | null {
  if (!price || !supplierCost) return null;
  if (price.sellingPriceCents === null || price.priceBasis !== "licensehub" || price.taxInclusive) return null;
  if (price.currency !== supplierCost.currency || price.sellingPriceCents <= 0) return null;
  const marginCents = price.sellingPriceCents - supplierCost.costCents;
  return { marginCents, marginBps: Math.round((marginCents * 10_000) / price.sellingPriceCents) };
}

/** The cost in force at `at`, from a history of costs (newest valid_from not after `at`). */
export function costAt<T extends { validFrom: Date }>(history: readonly T[], at: Date): T | null {
  return [...history].filter((c) => c.validFrom <= at).sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime())[0] ?? null;
}
