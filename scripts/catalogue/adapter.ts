// The one conversion from the importer's staged model to the storefront's flat Product record.
// A staged product that lacks something the storefront cannot work without is returned with reasons
// instead of being converted, so it can never reach the approved catalogue half-formed.

import type { Product } from "../../src/types/catalogue.ts";
import type { CatalogueProduct } from "./types.ts";

export type Adapted = { ok: true; product: Product } | { ok: false; reasons: string[] };

export function toStorefrontProduct(p: CatalogueProduct): Adapted {
  const reasons: string[] = [];
  if (p.priceCents === null) reasons.push("no price");
  if (!p.publisher) reasons.push("no publisher");
  if (!p.category) reasons.push("no category");
  if (reasons.length || p.priceCents === null || !p.publisher || !p.category) return { ok: false, reasons };

  return {
    ok: true,
    product: {
      id: p.id,
      familyId: p.familyId,
      slug: p.slug,
      slugAliases: p.slugAliases,
      sku: p.sku,
      name: p.name,
      variantLabel: p.variantLabel,
      publisher: p.publisher,
      category: p.category,
      subcategory: p.subcategory,
      platforms: p.platform.os,
      architecture: p.platform.architecture,
      edition: p.edition ?? null,
      kind: p.kind ?? "licence",
      shortDescription: p.shortDescription,
      description: p.description,
      features: p.features,
      included: p.included,
      requirements: p.requirements,
      activation: p.activation,
      licenceType: p.licence.type,
      termMonths: p.licence.termMonths,
      region: p.region.code,
      regionNote: p.region.raw,
      devices: p.licence.devices,
      users: p.licence.users,
      priceCents: p.priceCents,
      priceBasis: "licensehub",
      listPriceCents: p.listPriceCents,
      grossPriceCents: p.grossPriceCents,
      vatClass: p.vatClass,
      currency: "EUR",
      availability: p.availability,
      images: p.images.map(({ url, localPath, alt, role, rights, rightsRef }) => ({ url, localPath, alt, role, rights, rightsRef })),
      relations: p.relations,
      featured: p.badges.some((b) => b.toLowerCase() === "featured"),
      badges: p.badges,
      provenance: {},
      source: { name: p.source.website, id: p.source.id, url: p.source.url, importedAt: p.source.importedAt },
    },
  };
}
