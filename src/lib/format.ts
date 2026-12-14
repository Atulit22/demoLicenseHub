// Pure display helpers with no data-source dependency, so client components can use them
// without bundling the catalogue data. Client components import from here, never from lib/catalogue.

import type { AvailabilityStatus, BasketProduct, LicenceType, ProductKind, ProductView, Region, Sort } from "@/types/catalogue";
import { STORE_CURRENCY, STORE_LOCALE } from "./currency";

export const LICENCE_TYPE_LABEL: Record<LicenceType, string> = {
  subscription: "Subscription",
  perpetual: "Perpetual licence",
  "second-hand": "Second-hand licence",
};

export const SORT_LABEL: Record<Sort, string> = {
  featured: "Featured",
  relevance: "Relevance",
  availability: "Availability",
  "name-asc": "Name A–Z",
  "brand-asc": "Publisher A–Z",
  "price-asc": "Price: low to high",
  "price-desc": "Price: high to low",
};

export const REGION_NAME: Record<Region, string> = {
  EU: "European Union",
  DACH: "Germany, Austria, Switzerland",
  UK: "United Kingdom",
  US: "United States",
  APAC: "Asia-Pacific",
  WW: "Worldwide",
};

export const KIND_LABEL: Record<ProductKind, string> = { licence: "Licence", upgrade: "Upgrade licence", bundle: "Bundle" };

export const NOT_SPECIFIED = "Not specified";

/** Orders prices ascending with unknown prices last, whichever direction the caller sorts. */
export function comparePrice(a: number | null, b: number | null, dir: 1 | -1 = 1): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return (a - b) * dir;
}

export const PRICE_UNKNOWN = "Price unavailable";

export function formatPrice(priceCents: number | null): string {
  if (priceCents === null) return PRICE_UNKNOWN;
  return new Intl.NumberFormat(STORE_LOCALE, { style: "currency", currency: STORE_CURRENCY }).format(priceCents / 100);
}

/** Unknown licence information is shown as such, never as a default. */
export const licenceTypeLabel = (type: LicenceType | null): string => (type ? LICENCE_TYPE_LABEL[type] : "Licence type not specified");

export const regionLabel = (region: Region | null): string => (region ? region : "Region not specified");

export function describeTerm(termMonths: number | null, licenceType: LicenceType | null): string {
  if (termMonths !== null) {
    if (termMonths % 12 === 0) return termMonths === 12 ? "1 year" : `${termMonths / 12} years`;
    return `${termMonths} months`;
  }
  // A missing term means "no expiry" only for licences that are permanent by type.
  return licenceType === "perpetual" || licenceType === "second-hand" ? "No expiry" : "Term not specified";
}

export function describeUsage(devices: number | "unlimited" | null, users: number | null): string {
  const d = devices === null ? null : devices === "unlimited" ? "Unlimited devices" : `${devices} ${devices === 1 ? "device" : "devices"}`;
  const u = users === null ? null : `${users} ${users === 1 ? "user" : "users"}`;
  return [d, u].filter(Boolean).join(" · ") || "Devices and users not specified";
}

// ---------- availability ----------

export const LOW_STOCK_THRESHOLD = 3;

export const AVAILABILITY_TEXT: Record<AvailabilityStatus, string> = {
  "in-stock": "In stock",
  "low-stock": "Low stock",
  "out-of-stock": "Out of stock",
  unavailable: "Unavailable",
  unknown: "Not yet available to order",
};

export const AVAILABILITY_TONE: Record<AvailabilityStatus, string> = {
  "in-stock": "text-success",
  "low-stock": "text-warning",
  "out-of-stock": "text-danger",
  unavailable: "text-danger",
  unknown: "text-fg-muted",
};

/**
 * The one rule for "can this go in the basket". Unknown availability is not purchasable: the
 * storefront must not sell something the source has not confirmed.
 */
export const canPurchase = (status: AvailabilityStatus): boolean => status === "in-stock" || status === "low-stock";

/** Status for a source that only gives a unit count. */
export function availabilityFromQuantity(quantity: number): AvailabilityStatus {
  return quantity <= 0 ? "out-of-stock" : quantity <= LOW_STOCK_THRESHOLD ? "low-stock" : "in-stock";
}

/**
 * Tresbizz's own selling price, or null. A publisher reference price is information, never a selling
 * price, so it is ignored here (sorting, "from" prices and the purchase rule all use this).
 */
export const sellingPrice = (p: Pick<ProductView, "priceCents" | "priceBasis">): number | null => (p.priceBasis === "licensehub" ? p.priceCents : null);

/**
 * The one definition of "a commercial, orderable product": a Tresbizz selling price AND confirmed
 * availability. Everything else is a reference product: listed for information, never purchasable.
 */
export const isOrderable = (p: Pick<ProductView, "priceCents" | "priceBasis" | "availability">): boolean => sellingPrice(p) !== null && canPurchase(p.availability.status);

/**
 * Availability as the storefront may act on it. A record that claims a purchasable status without a
 * Tresbizz selling price is a reference product: it is shown and treated as "not yet available".
 */
export const effectiveAvailability = (p: Pick<ProductView, "priceCents" | "priceBasis" | "availability">): AvailabilityStatus =>
  canPurchase(p.availability.status) && !isOrderable(p) ? "unknown" : p.availability.status;

// ---------- basket ----------

export function toBasketProduct(p: ProductView): BasketProduct {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    publisher: p.publisher.name,
    category: p.category.slug,
    priceCents: p.priceCents ?? 0,
    purchasable: isOrderable(p),
  };
}

// ---------- listing facts ----------

/**
 * The licence facts a card can state, using only values that are known. Unknown values are left out
 * rather than printed as "not specified", so a sparse record gives a short card, not a noisy one.
 */
export function cardFacts(p: Pick<ProductView, "licenceType" | "region" | "termMonths" | "devices" | "users" | "platforms">): { primary: string[]; secondary: string[] } {
  const primary = [p.licenceType ? LICENCE_TYPE_LABEL[p.licenceType] : null, p.region, p.platforms.length ? p.platforms.slice(0, 2).join(", ") : null].filter((x): x is string => Boolean(x));
  const usage = p.devices !== null || p.users !== null ? describeUsage(p.devices, p.users) : null;
  const termKnown = p.termMonths !== null || p.licenceType === "perpetual" || p.licenceType === "second-hand";
  const secondary = [usage, termKnown ? describeTerm(p.termMonths, p.licenceType) : null].filter((x): x is string => Boolean(x));
  return { primary, secondary };
}

/** Whole-percent reduction when, and only when, the catalogue holds a higher list price. */
export function discountPercent(priceCents: number | null, listPriceCents: number | null): number {
  return priceCents !== null && listPriceCents && listPriceCents > priceCents ? Math.round((1 - priceCents / listPriceCents) * 100) : 0;
}
