// Shared by the reference-catalogue builders (one module per category: windows.ts, ...). A Spec is the
// compact, hand-written description of a publisher-reference product; build() expands it into a Product
// with every commercial field left unknown. Adding a category later = a new module of Specs + category data.

import { NO_RELATIONS, type FieldProvenance, type Product, type ProductKind, type ProductProvenance, type ProductRelations, type LicenceType } from "../../../src/types/catalogue.ts";

export const IMPORTED_AT = "2026-10-26T00:00:00.000Z";
export const UNCONFIRMED = "Publisher reference listing. Supply and pricing from LicenseHub have not been confirmed.";

export interface Spec {
  id: string;
  slug: string;
  familyId?: string;
  name: string;
  variantLabel?: string;
  edition?: string;
  kind?: ProductKind;
  architecture?: string;
  publisher: string;
  category: string;
  subcategory: string;
  platforms: string[];
  /** Omit when the source does not state it (it stays null, never defaulted). */
  licenceType?: LicenceType;
  termMonths?: number;
  devices?: number | "unlimited";
  users?: number;
  short: string;
  description: string;
  features: string[];
  included?: string[];
  requirements?: Product["requirements"];
  activation?: string;
  featured?: boolean;
  related?: string[];
  bundles?: string[];
  upgrades?: string[];
  /** Identity source: where the product's existence and name come from. */
  sourceName: string;
  sourceUrl: string;
  /** Where the requirements came from. Omit when there are none (they then stay empty). */
  requirementsSource?: FieldProvenance;
}

export const NO_COMMERCIAL: FieldProvenance = { source: null, url: null, verified: false, checkedAt: null, note: "None. No LicenseHub price, stock, supplier, SKU or delivery terms exist for this record." };
export const NO_IMAGES: FieldProvenance = { source: null, url: null, verified: false, checkedAt: null, note: "No authorised image. The storefront draws category artwork." };

export function build(s: Spec): Product {
  const relations: ProductRelations = { ...NO_RELATIONS, related: s.related ?? [], bundles: s.bundles ?? [], upgrades: s.upgrades ?? [] };
  return {
    id: s.id,
    familyId: s.familyId ?? s.id,
    slug: s.slug,
    slugAliases: [],
    sku: null,
    name: s.name,
    variantLabel: s.variantLabel ?? null,
    publisher: s.publisher,
    category: s.category,
    subcategory: s.subcategory,
    platforms: s.platforms,
    architecture: s.architecture ?? null,
    edition: s.edition ?? null,
    kind: s.kind ?? "licence",
    shortDescription: s.short,
    description: s.description,
    features: s.features,
    included: s.included ?? [],
    requirements: s.requirements ?? { general: [], minimum: [], recommended: [] },
    activation: s.activation ?? null,
    licenceType: s.licenceType ?? null,
    termMonths: s.termMonths ?? null,
    region: null,
    regionNote: null,
    devices: s.devices ?? null,
    users: s.users ?? null,
    priceCents: null,
    priceBasis: null,
    listPriceCents: null,
    grossPriceCents: null,
    vatClass: "unknown",
    currency: "EUR",
    availability: { status: "unknown", quantity: null, text: UNCONFIRMED, delivery: null },
    images: [],
    relations,
    featured: s.featured ?? false,
    badges: [],
    source: { name: s.sourceName, id: null, url: s.sourceUrl, importedAt: IMPORTED_AT },
    provenance: provenance(s),
  };
}

function provenance(s: Spec): ProductProvenance {
  return {
    identity: { source: s.sourceName, url: s.sourceUrl, verified: false, checkedAt: null, note: "Product identity only (which edition / upgrade / bundle exists). Not a supplier, price or stock source." },
    ...(s.requirementsSource ? { requirements: s.requirementsSource } : {}),
    commercial: NO_COMMERCIAL,
    images: NO_IMAGES,
  };
}
