// Plain domain types. No React, no data source. UI components receive these as props.
//
// Three shapes, from heaviest to lightest:
//   Product        one purchasable record as stored in the catalogue (approved JSON, later a database)
//   ProductDetail  a Product joined with names and siblings, for the product page
//   ProductView    the slim card shape; this is all the listing, basket, wishlist and compare need

export const LICENCE_TYPES = ["subscription", "perpetual", "second-hand"] as const;
export type LicenceType = (typeof LICENCE_TYPES)[number];

/** What kind of record this is: a plain licence, an upgrade licence, or a bundle of several products. */
export const PRODUCT_KINDS = ["licence", "upgrade", "bundle"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const REGIONS = ["EU", "DACH", "UK", "US", "APAC", "WW"] as const;
export type Region = (typeof REGIONS)[number];

// ---------- availability ----------

/**
 * `unavailable` = the source says the product cannot currently be sold (withdrawn, restricted).
 * `unknown` = the source does not say. Unknown is never treated as purchasable.
 */
export const AVAILABILITY_STATUSES = ["in-stock", "low-stock", "out-of-stock", "unavailable", "unknown"] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export interface Availability {
  status: AvailabilityStatus;
  /** Units on hand when the source gives a count; null otherwise. Informational only. */
  quantity: number | null;
  /** The source's own wording, kept for audit; not shown to customers. */
  text: string | null;
  /** Delivery note from the source (e.g. "instant digital delivery"). */
  delivery: string | null;
}

// ---------- pricing ----------

/**
 * VAT treatment of a product. Only the class is stored: the rate for a class is a business/tax
 * decision that lives in lib/vat.ts, never in catalogue data. "unknown" until the source says.
 */
export const VAT_CLASSES = ["standard", "reduced", "zero", "unknown"] as const;
export type VatClass = (typeof VAT_CLASSES)[number];

// ---------- images, relations, provenance ----------

export interface ProductImage {
  /** Original source URL. Kept for provenance; never rendered unless rights are "authorized". */
  url: string | null;
  /** Hosted copy under /public (e.g. "/catalogue/abc.webp"). The only thing the storefront renders. */
  localPath: string | null;
  alt: string | null;
  role: "primary" | "gallery";
  rights: "authorized" | "unverified";
  /** Where the permission is recorded (contract, email, licence id). */
  rightsRef: string | null;
}

/** Product ids. Resolved server-side; ids that no longer exist are dropped. */
export interface ProductRelations {
  related: string[];
  recommended: string[];
  bundles: string[];
  upgrades: string[];
}

export const NO_RELATIONS: ProductRelations = Object.freeze({ related: [], recommended: [], bundles: [], upgrades: [] }) as ProductRelations;

/**
 * Provenance per group of facts. `ProductSource` is the identity source (where the product's existence and name come
 * from); this says where each other group came from, so a technical requirement is never attributed to a retailer
 * and a commercial fact is never implied. `verified` = checked against the cited page on `checkedAt`.
 */
export const FIELD_GROUPS = ["identity", "requirements", "commercial", "images"] as const;
export type FieldGroup = (typeof FIELD_GROUPS)[number];
export interface FieldProvenance {
  source: string | null;
  url: string | null;
  verified: boolean;
  checkedAt: string | null;
  note: string | null;
}
export type ProductProvenance = Partial<Record<FieldGroup, FieldProvenance>>;

/** Where a record came from. Internal: never shown to customers. */
export interface ProductSource {
  name: string; // e.g. the supplier or feed name
  id: string | null; // the source's own identifier
  url: string | null;
  importedAt: string | null; // ISO timestamp of the import that last wrote this record
}

// ---------- the catalogue record ----------

export interface Publisher {
  slug: string;
  name: string;
  description: string;
}

export interface Subcategory {
  slug: string;
  name: string;
}

export interface Category {
  slug: string;
  name: string;
  description: string;
  subcategories?: Subcategory[];
}

/**
 * One purchasable item. A product family (several editions / terms / device counts of the same
 * software) is several Product records sharing a `familyId`; each has its own id, sku and slug, so
 * the basket, wishlist and compare lists can keep storing a single id string per item.
 */
export interface Product {
  /** Stable internal id. Never changes, never reused. This is what browser storage holds. */
  id: string;
  /** Groups the purchasable variants of one product family. Equals `id` for a standalone product. */
  familyId: string;
  /** Current URL slug. May change (see slugAliases); the id never does. */
  slug: string;
  /** Previous slugs that must keep resolving (permanent redirect to `slug`). */
  slugAliases: string[];
  sku: string | null;
  name: string;
  /** Short label that tells variants of one family apart, e.g. "3 PCs · 1 year". */
  variantLabel: string | null;

  publisher: string; // publisher slug
  category: string; // category slug
  subcategory: string | null; // subcategory slug, within `category`
  platforms: string[]; // operating systems / platforms, as stated by the source
  architecture: string | null;
  /** Edition within the product line (e.g. "Pro", "Home"). null = not applicable / not stated. */
  edition: string | null;
  kind: ProductKind;

  shortDescription: string | null;
  description: string | null;
  features: string[];
  included: string[];
  requirements: { general: string[]; minimum: string[]; recommended: string[] };
  activation: string | null; // activation method / instructions

  /** null = the source does not say. Never filled with a default. */
  licenceType: LicenceType | null;
  /** Months. null = no expiry when licenceType is perpetual / second-hand; "unknown" otherwise. */
  termMonths: number | null;
  /** null = unresolved; the source's wording is in `regionNote`. */
  region: Region | null;
  regionNote: string | null;
  devices: number | "unlimited" | null;
  users: number | null;

  /**
   * LicenseHub selling price, EUR, integer cents, excluding VAT. Already reflects any sale.
   * null = no price is known; the product is listed without one and cannot be bought.
   */
  priceCents: number | null;
  /**
   * Whose price `priceCents` is. "licensehub" = a LicenseHub commercial price; "publisher-reference" =
   * the publisher's published list price kept for development, never a LicenseHub offer; null = unpriced.
   * Supplier cost and margin will join here when the commercial catalogue exists.
   */
  priceBasis: "licensehub" | "publisher-reference" | null;
  /** Reference price before a discount. A sale is `listPriceCents > priceCents`. */
  listPriceCents: number | null;
  /** VAT-inclusive price exactly as the source stated it, kept for reconciliation. Not used for maths. */
  grossPriceCents: number | null;
  vatClass: VatClass;
  currency: "EUR";

  availability: Availability;
  images: ProductImage[];
  relations: ProductRelations;
  featured: boolean;
  /** Flagged by an administrator for the home page "Best Sellers" tab. Absent = not flagged. */
  bestSeller?: boolean;
  badges: string[];

  source: ProductSource;
  provenance: ProductProvenance;
}

// ---------- derived shapes ----------

/** A product joined with display names, ready for cards. Deliberately slim: this crosses to the client. */
export interface ProductView {
  id: string;
  familyId: string;
  slug: string;
  name: string;
  variantLabel: string | null;
  publisher: { slug: string; name: string };
  category: { slug: string; name: string };
  subcategory: { slug: string; name: string } | null;
  sku: string | null;
  /** Short description, falling back to the long one; null when the source has neither. */
  description: string | null;
  /** Short feature list; only populated where a card has room to show it. */
  features?: string[];
  licenceType: LicenceType | null;
  termMonths: number | null;
  region: Region | null;
  devices: number | "unlimited" | null;
  users: number | null;
  priceCents: number | null;
  listPriceCents: number | null;
  priceBasis: Product["priceBasis"];
  availability: Availability;
  featured: boolean;
  platforms: string[];
  architecture: string | null;
  edition: string | null;
  kind: ProductKind;
  /**
   * Set on listing cards when the catalogue holds several purchasable variants of this product
   * (same familyId): the card stands for the family and shows "From <price>". Null for a single product.
   */
  family: { count: number; fromPriceCents: number | null } | null;
  /** The primary image the storefront may render (authorised and hosted); null means "use the artwork". */
  image: { src: string; alt: string } | null;
}

/** One purchasable member of a product family; the variant picker is built from these. */
export interface VariantSummary {
  id: string;
  slug: string;
  sku: string | null;
  name: string;
  variantLabel: string | null;
  licenceType: LicenceType | null;
  termMonths: number | null;
  devices: number | "unlimited" | null;
  users: number | null;
  region: Region | null;
  platforms: string[];
  priceCents: number | null;
  listPriceCents: number | null;
  availability: AvailabilityStatus;
}

export interface ProductDetail extends ProductView {
  shortDescription: string | null;
  sku: string | null;
  subcategory: { slug: string; name: string } | null;
  platforms: string[];
  architecture: string | null;
  regionNote: string | null;
  activation: string | null;
  features: string[];
  included: string[];
  /** General requirements, then "Minimum: ..." and "Recommended: ..." lines. */
  requirements: string[];
  gallery: { src: string; alt: string }[];
  /** Deterministic suggestions (never random); the page renders a section only when it has enough. */
  suggestions: { similar: ProductView[]; samePublisher: ProductView[] };
  vatClass: Product["vatClass"];
  /** Other purchasable variants of this product family (excluding this one), cheapest first. */
  variants: VariantSummary[];
  relations: Record<keyof ProductRelations, ProductView[]>;
}

export interface DirectoryEntry {
  slug: string;
  name: string;
  description: string;
  productCount: number;
}

export interface PublisherEntry extends DirectoryEntry {
  /** Display names of the categories this publisher has products in. */
  categories: string[];
  categorySlugs: string[];
}

// ---------- querying ----------

export const SORTS = ["featured", "relevance", "name-asc", "brand-asc", "price-asc", "price-desc", "availability"] as const;
export type Sort = (typeof SORTS)[number];

export const AVAILABILITY_FILTERS = ["orderable", "reference"] as const;
export type AvailabilityFilter = (typeof AVAILABILITY_FILTERS)[number];

export interface CatalogueQuery {
  q?: string;
  edition?: string;
  architecture?: string;
  /** "orderable" = can be bought now; "reference" = listed for information only. */
  availability?: AvailabilityFilter;
  publisher?: string;
  category?: string;
  subcategory?: string;
  platform?: string;
  region?: Region;
  type?: LicenceType;
  sort: Sort;
  /** 1-based page number. */
  page: number;
}

/** The filter values the catalogue can actually support, so the UI never offers a filter that matches nothing. */
export interface FilterFacets {
  regions: Region[];
  types: LicenceType[];
  platforms: string[];
  subcategories: { slug: string; name: string; category: string }[];
  editions: string[];
  architectures: string[];
  /** Publishers with at least one product in scope. */
  publishers: { slug: string; name: string }[];
  /** Offered only when both orderable and reference products exist in scope. */
  availability: AvailabilityFilter[];
}

/** A category with its subcategories and product-family counts, for category pages. */
export interface CategoryDetail {
  slug: string;
  name: string;
  description: string;
  familyCount: number;
  subcategories: { slug: string; name: string; familyCount: number }[];
}

export interface ProductPage {
  items: ProductView[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** The query with unknown publisher / category dropped and the page clamped to the real range. */
  query: CatalogueQuery;
}

/**
 * The slice of a product the basket UI needs, derived from a ProductView on the client after a
 * server lookup by id. Product data has one source and is never copied into storage.
 */
export interface BasketProduct {
  id: string; // the stable product id; this is what the basket stores
  slug: string;
  name: string;
  publisher: string;
  category: string; // category slug, for the artwork
  priceCents: number; // EUR, excluding VAT
  /** False when the availability model says the item cannot be bought right now. */
  purchasable: boolean;
}

/** Everything a catalogue source supplies. Approved JSON today; a database later, behind the same shape. */
export interface CatalogueData {
  products: Product[];
  publishers: Publisher[];
  categories: Category[];
}

// ---------- home shelf ----------

/** One way a product can belong to a shelf tab: every field given must match (publisher AND category...). */
export interface ShelfMatcher {
  category?: string;
  subcategory?: string;
  publisher?: string;
}

/**
 * What a home shelf tab lists. `any` holds alternative matchers (a product matching one is in); `bestSeller` keeps
 * only products an administrator flagged. `order` is "newest" (most recently added first) or "curated" (orderable
 * first, then featured, then by name). Each product is its own card: variants are not collapsed into families.
 */
export interface ShelfSpec {
  any?: readonly ShelfMatcher[];
  bestSeller?: boolean;
  order: "newest" | "curated";
}
