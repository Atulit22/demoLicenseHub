// Importer-side ("staged") catalogue model. Every source format is parsed to RawRecord[], normalised to
// CatalogueProduct, validated, and written as plain JSON. No React, no Next.js.
// Nothing here is guessed: a field the source does not provide is null / empty.
//
// CatalogueProduct is the rich, review-friendly staging shape. The storefront reads the flat
// `Product` in src/types/catalogue.ts; scripts/catalogue/adapter.ts is the one conversion between them.

import type { AvailabilityStatus, ProductRelations, VatClass } from "../../src/types/catalogue.ts";

export type { AvailabilityStatus, ProductRelations, VatClass };

export const REGION_CODES = ["EU", "DACH", "UK", "US", "APAC", "WW"] as const;
export type RegionCode = (typeof REGION_CODES)[number];
export type LicenceKind = "subscription" | "perpetual" | "second-hand";
export type SourceFormat = "json" | "csv" | "xml" | "html" | "xlsx";

/** One record as found in the source, before any mapping. */
export type RawRecord = Record<string, unknown>;

export interface Issue {
  level: "error" | "warning";
  code: string;
  message: string;
}

export interface ParseIssue {
  location: string; // file name (and row/index where known)
  message: string;
}

export interface ParsedRecord {
  record: RawRecord;
  location: string; // "file.csv#row 4", used in reports
  /** URL the record was read from, when the format knows it (saved HTML pages). */
  pageUrl?: string;
}

export interface ParsedSource {
  records: ParsedRecord[];
  issues: ParseIssue[];
}

export interface ImageRef {
  /** Original source URL, if the source provided one. */
  url: string | null;
  /** Path under /public once an authorised asset has been downloaded. */
  localPath: string | null;
  alt: string | null;
  role: "primary" | "gallery";
  /** "authorized" only when the importer was told so. Everything else needs client sign-off. */
  rights: "authorized" | "unverified";
  rightsRef: string | null;
}

export interface CatalogueProduct {
  id: string; // stable: derived from the source id, else from the uniqueness key
  /** Groups the purchasable variants of one product family; equals `id` for a standalone product. */
  familyId: string;
  slug: string; // pinned through the slug map, never regenerated from the name
  slugAliases: string[];
  /** Optional until suppliers provide it: edition within the product line, and licence / upgrade / bundle. */
  edition?: string | null;
  kind?: "licence" | "upgrade" | "bundle";
  name: string;
  /** e.g. "3 devices · 1 year"; only set for members of a family. */
  variantLabel: string | null;
  sku: string | null;
  productType: string | null;
  publisher: string | null; // publisher slug
  category: string | null; // category slug
  subcategory: string | null; // subcategory slug (within category)

  priceCents: number | null; // integer cents, EXCLUDING VAT
  listPriceCents: number | null;
  /** VAT-inclusive price as stated by the source, when the source's prices include VAT. */
  grossPriceCents: number | null;
  vatClass: VatClass;
  discountPercent: number | null; // only when the source displays one
  subscriptionPriceCents: number | null;
  currency: "EUR";
  priceLabel: string | null;

  shortDescription: string | null;
  description: string | null;
  features: string[];
  included: string[];
  specifications: Record<string, string>;
  requirements: { general: string[]; minimum: string[]; recommended: string[] };
  importantNotes: string[];
  activation: string | null;

  licence: {
    type: LicenceKind | null;
    typeRaw: string | null;
    edition: string | null;
    version: string | null;
    termMonths: number | null; // null with type "perpetual" = no expiry
    termRaw: string | null;
    devices: number | "unlimited" | null;
    users: number | null;
  };
  platform: { os: string[]; architecture: string | null; raw: string | null };
  region: { code: RegionCode | null; raw: string | null; languages: string[] };
  availability: { status: AvailabilityStatus; quantity: number | null; text: string | null; delivery: string | null };

  images: ImageRef[];
  badges: string[];
  relations: ProductRelations; // product ids, resolved from the source's references

  source: { website: string; url: string | null; id: string | null; importedAt: string | null };
}

export interface CategoryEntry {
  slug: string;
  name: string;
  subcategories: { slug: string; name: string }[];
  productCount: number;
}

export interface PublisherEntry {
  slug: string;
  name: string;
  productCount: number;
}

export interface Catalogue {
  products: CatalogueProduct[];
  categories: CategoryEntry[];
  publishers: PublisherEntry[];
}

export interface ReportEntry {
  location: string;
  product: string | null;
  issues: Issue[];
}

export interface ImportReport {
  generatedAt: string;
  source: { path: string; format: SourceFormat; website: string };
  /** How the source's prices were read. "gross" prices were converted to net with vatRateBps. */
  priceBasis: { basis: "net" | "gross"; vatRateBps: number | null };
  recordsDiscovered: number;
  recordsImported: number;
  recordsSkipped: number;
  duplicates: { location: string; product: string; duplicateOf: string; samePrice: boolean }[];
  invalid: ReportEntry[];
  parsingErrors: ParseIssue[];
  missing: { price: number; images: number; descriptions: number; categories: number; publishers: number };
  productsWithVariants: number; // products that belong to a family of two or more
  productsWithGallery: number;
  categories: number;
  subcategories: number;
  publishers: number;
  imagesCollected: number;
  /** Products whose images are not marked authorised; client sign-off needed before reuse. */
  imagesNeedingAuthorisation: string[];
  productsWithoutImages: string[];
  warnings: ReportEntry[];
}

/** Maps a canonical field to extra source column names; merged ahead of the built-in aliases. */
export type FieldMapping = Record<string, string[]>;
