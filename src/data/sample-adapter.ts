// Turns the temporary sample records into the production Product model. This is the only place
// that knows the sample shape. Nothing here invents catalogue facts: every field the samples do not
// have is null / empty. The generic per-category "included" and "requirements" boilerplate is copied
// onto each sample product here so the rest of the code reads them from the product, never from a category.

import type { CatalogueData, Product } from "@/types/catalogue";
import { NO_RELATIONS } from "@/types/catalogue";
import { availabilityFromQuantity } from "@/lib/format";
import { categories, products, publishers } from "./sample-catalogue";
import { categoryDetails, featuresBySlug } from "./sample-details";

export function loadSampleCatalogue(): CatalogueData {
  const mapped: Product[] = products.map((p) => {
    const boilerplate = categoryDetails[p.category] ?? { included: [], requirements: [] };
    return {
      // Sample ids equal their slugs, so baskets / wishlists saved before ids existed stay valid.
      id: p.slug,
      familyId: p.slug,
      slug: p.slug,
      slugAliases: [],
      sku: null,
      name: p.name,
      variantLabel: null,
      publisher: p.publisher,
      category: p.category,
      subcategory: null,
      platforms: [],
      architecture: null, edition: null, kind: "licence", provenance: {},
      shortDescription: null,
      description: p.description,
      features: featuresBySlug[p.slug] ?? [],
      included: boilerplate.included,
      requirements: { general: boilerplate.requirements, minimum: [], recommended: [] },
      activation: null,
      licenceType: p.licenceType,
      termMonths: p.termMonths,
      region: p.region,
      regionNote: null,
      devices: p.devices,
      users: p.users,
      priceCents: p.priceCents,
      priceBasis: "licensehub",
      listPriceCents: p.listPriceCents ?? null,
      grossPriceCents: null,
      vatClass: "unknown",
      currency: "EUR",
      availability: { status: availabilityFromQuantity(p.stock), quantity: p.stock, text: null, delivery: null },
      images: [],
      relations: NO_RELATIONS,
      featured: p.featured ?? false,
      badges: [],
      source: { name: "sample", id: null, url: null, importedAt: null },
    };
  });
  return { products: mapped, publishers, categories };
}
