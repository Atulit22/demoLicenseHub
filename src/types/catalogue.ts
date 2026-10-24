// Plain domain types. No React, no data source. UI components receive these as props.

export const LICENCE_TYPES = ["subscription", "perpetual", "second-hand"] as const;
export type LicenceType = (typeof LICENCE_TYPES)[number];

export const REGIONS = ["EU", "DACH", "UK", "US", "APAC", "WW"] as const;
export type Region = (typeof REGIONS)[number];

export interface Publisher {
  slug: string;
  name: string;
  description: string;
}

export interface Category {
  slug: string;
  name: string;
  description: string;
}

export interface Product {
  slug: string;
  name: string;
  publisher: string; // publisher slug
  category: string; // category slug
  description: string;
  licenceType: LicenceType;
  termMonths: number | null; // null = no expiry
  region: Region;
  devices: number | "unlimited";
  users: number;
  priceCents: number; // EUR, excluding VAT, sample value
  listPriceCents?: number; // reference price before a discount; cards only show it when it is higher than priceCents
  stock: number; // sample value
  featured?: boolean;
}

/** A product joined with display names, ready for cards. */
export interface ProductView extends Omit<Product, "publisher" | "category"> {
  /** Short feature list; only populated where a card has room to show it. */
  features?: string[];
  publisher: { slug: string; name: string };
  category: { slug: string; name: string };
}

export interface DirectoryEntry {
  slug: string;
  name: string;
  description: string;
  productCount: number;
}

export interface PublisherEntry extends DirectoryEntry {
  categories: string[];
}

export const SORTS = ["featured", "name-asc", "brand-asc", "price-asc", "price-desc"] as const;
export type Sort = (typeof SORTS)[number];

export interface CatalogueQuery {
  q?: string;
  publisher?: string;
  category?: string;
  region?: Region;
  type?: LicenceType;
  sort: Sort;
}

export interface ProductDetail extends ProductView {
  features: string[];
  included: string[];
  requirements: string[];
}

/**
 * The slice of a product the basket UI needs. Built from the catalogue on the server and handed to
 * the client provider, so product data has one source and is never copied into storage.
 */
export interface BasketProduct {
  id: string; // the catalogue slug; this is what the basket stores
  slug: string;
  name: string;
  publisher: string;
  category: string; // category slug, for the artwork
  priceCents: number; // EUR, excluding VAT
  inStock: boolean;
}
