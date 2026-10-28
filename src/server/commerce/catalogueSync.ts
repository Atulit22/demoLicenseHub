// Maps the storefront catalogue (src/types/catalogue.ts) onto the commerce tables. Pure: the seed script
// writes the result with Prisma; tests read it directly.
//
// The approved catalogue JSON is the SEED / IMPORT source; PostgreSQL is the runtime source of truth the storefront
// reads. This mapping turns catalogue records into rows, and it is deliberately conservative: every record it produces is
// `origin: reference`, `status: inactive`, `availability: unknown`, with NO price rows, NO stock and NO SKU
// beyond what the catalogue itself states (none today). Promoting a record to a sellable one is a
// reviewed, commercial step this phase does not take.

import type { CatalogueData, Product, ProductProvenance } from "../../types/catalogue";

export interface VariantRow {
  catalogueProductId: string;
  catalogueFamilyId: string;
  slug: string;
  sku: string | null;
  name: string;
  variantLabel: string | null;
  shortDescription: string | null;
  description: string | null;
  features: string[];
  platforms: string[];
  edition: string | null;
  kind: "licence" | "upgrade" | "bundle";
  architecture: string | null;
  included: string[];
  requirements: Product["requirements"];
  activation: string | null;
  regionNote: string | null;
  availabilityText: null;
  deliveryNote: null;
  featured: boolean;
  badges: string[];
  provenance: ProductProvenance;
  /** Position of the product in the source, to keep list order stable. */
  relations: RelationRow[];
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  devices: number | null;
  devicesUnlimited: boolean;
  users: number | null;
  region: string | null;
  taxClass: "unknown";
  status: "inactive";
  origin: "reference";
  availability: "unknown";
  stockQuantity: null;
  images: unknown[];
  sourceName: string | null;
  sourceUrl: string | null;
  sourceImportedAt: Date | null;
  publisherSlug: string;
  categorySlug: string;
  subcategorySlug: string | null;
  slugAliases: string[];
}

export type RelationKindName = "related" | "recommended" | "bundle" | "upgrade";
export interface RelationRow {
  toCatalogueProductId: string;
  kind: RelationKindName;
  position: number;
}

export interface FamilyRow {
  catalogueFamilyId: string;
  publisherSlug: string;
  categorySlug: string;
  subcategorySlug: string | null;
}

export interface SyncPlan {
  /** Array order is the display order (stored as `position`). */
  publishers: { slug: string; name: string; description: string }[];
  categories: { slug: string; name: string; description: string; subcategories: { slug: string; name: string }[] }[];
  families: FamilyRow[];
  variants: VariantRow[];
}

const RELATION_KIND = { related: "related", recommended: "recommended", bundles: "bundle", upgrades: "upgrade" } as const;

const licence = (t: Product["licenceType"]): VariantRow["licenceType"] => (t === "second-hand" ? "second_hand" : t);

export function planCatalogueSync(data: CatalogueData): SyncPlan {
  const families = new Map<string, FamilyRow>();
  const variants = data.products.map((p): VariantRow => {
    if (!families.has(p.familyId)) families.set(p.familyId, { catalogueFamilyId: p.familyId, publisherSlug: p.publisher, categorySlug: p.category, subcategorySlug: p.subcategory });
    return {
      catalogueProductId: p.id,
      catalogueFamilyId: p.familyId,
      slug: p.slug,
      sku: p.sku,
      name: p.name,
      variantLabel: p.variantLabel,
      shortDescription: p.shortDescription,
      description: p.description,
      features: p.features,
      platforms: p.platforms,
      edition: p.edition,
      kind: p.kind,
      architecture: p.architecture,
      included: p.included,
      requirements: p.requirements,
      activation: p.activation,
      regionNote: p.regionNote,
      availabilityText: null, // reference wording is never stored as availability text
      deliveryNote: null,
      featured: p.featured,
      badges: p.badges,
      provenance: p.provenance ?? {},
      relations: (Object.entries(RELATION_KIND) as [keyof Product["relations"], RelationKindName][]).flatMap(([key, kind]) => p.relations[key].map((to, position) => ({ toCatalogueProductId: to, kind, position }))),
      licenceType: licence(p.licenceType),
      termMonths: p.termMonths,
      devices: typeof p.devices === "number" ? p.devices : null,
      devicesUnlimited: p.devices === "unlimited",
      users: p.users,
      region: p.region,
      taxClass: "unknown",
      status: "inactive",
      origin: "reference",
      availability: "unknown",
      stockQuantity: null,
      images: p.images,
      sourceName: p.source.name,
      sourceUrl: p.source.url,
      sourceImportedAt: p.source.importedAt ? new Date(p.source.importedAt) : null,
      publisherSlug: p.publisher,
      categorySlug: p.category,
      subcategorySlug: p.subcategory,
      slugAliases: p.slugAliases,
    };
  });
  return {
    publishers: data.publishers.map(({ slug, name, description }) => ({ slug, name, description })),
    categories: data.categories.map((c) => ({ slug: c.slug, name: c.name, description: c.description, subcategories: (c.subcategories ?? []).map(({ slug, name }) => ({ slug, name })) })),
    families: [...families.values()],
    variants,
  };
}
