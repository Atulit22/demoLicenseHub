// Pure mappers from stored Products to the shapes the UI receives. No data source here.

import type { Category, Product, ProductDetail, ProductImage, ProductView, Publisher, VariantSummary } from "@/types/catalogue";

export interface Directories {
  publisher(slug: string): Publisher;
  category(slug: string): Category;
}

/**
 * The only images the storefront may render: authorised AND hosted locally. A source URL on its own
 * is provenance, not permission, so unauthorised or remote-only images fall back to the artwork.
 */
export function renderableImage(img: ProductImage | undefined, fallbackAlt: string): { src: string; alt: string } | null {
  if (!img || img.rights !== "authorized" || !img.localPath || !img.localPath.startsWith("/")) return null;
  return { src: img.localPath, alt: img.alt ?? fallbackAlt };
}

export function toView(p: Product, d: Directories): ProductView {
  const publisher = d.publisher(p.publisher);
  const category = d.category(p.category);
  const primary = p.images.find((i) => i.role === "primary") ?? p.images[0];
  return {
    id: p.id,
    familyId: p.familyId,
    slug: p.slug,
    name: p.name,
    variantLabel: p.variantLabel,
    publisher: { slug: publisher.slug, name: publisher.name },
    category: { slug: category.slug, name: category.name },
    subcategory: category.subcategories?.find((s) => s.slug === p.subcategory) ?? null,
    sku: p.sku,
    description: p.shortDescription ?? p.description,
    platforms: p.platforms,
    architecture: p.architecture,
    edition: p.edition,
    kind: p.kind,
    family: null,
    licenceType: p.licenceType,
    termMonths: p.termMonths,
    region: p.region,
    devices: p.devices,
    users: p.users,
    priceCents: p.priceCents,
    listPriceCents: p.listPriceCents,
    priceBasis: p.priceBasis,
    // The status and the delivery note are what the storefront shows. The exact unit count and the source's own wording are internal ("not shown
    // to customers", types/catalogue.ts) and the UI never reads them, so they are not sent to the browser (audit A6).
    availability: { status: p.availability.status, quantity: null, text: null, delivery: p.availability.delivery },
    featured: p.featured,
    image: renderableImage(primary, p.name),
  };
}

export function toVariantSummary(p: Product): VariantSummary {
  return {
    id: p.id,
    slug: p.slug,
    sku: p.sku,
    name: p.name,
    variantLabel: p.variantLabel,
    licenceType: p.licenceType,
    termMonths: p.termMonths,
    devices: p.devices,
    users: p.users,
    region: p.region,
    platforms: p.platforms,
    priceCents: p.priceCents,
    listPriceCents: p.listPriceCents,
    availability: p.availability.status,
  };
}

export function flattenRequirements(r: Product["requirements"]): string[] {
  return [...r.general, ...r.minimum.map((x) => `Minimum: ${x}`), ...r.recommended.map((x) => `Recommended: ${x}`)];
}

export function toDetail(
  p: Product,
  d: Directories,
  extras: Pick<ProductDetail, "variants" | "relations" | "suggestions">,
): ProductDetail {
  const view = toView(p, d);
  const sub = p.subcategory ? d.category(p.category).subcategories?.find((s) => s.slug === p.subcategory) : undefined;
  return {
    ...view,
    // The page shows the full description; cards use the short one.
    description: p.description ?? p.shortDescription,
    shortDescription: p.shortDescription,
    sku: p.sku,
    subcategory: sub ? { slug: sub.slug, name: sub.name } : null,
    platforms: p.platforms,
    architecture: p.architecture,
    regionNote: p.regionNote,
    activation: p.activation,
    features: p.features,
    included: p.included,
    requirements: flattenRequirements(p.requirements),
    // Primary image first, then the gallery in source order.
    gallery: [...p.images].sort((a, b) => Number(b.role === "primary") - Number(a.role === "primary")).flatMap((i) => renderableImage(i, p.name) ?? []),
    vatClass: p.vatClass,
    ...extras,
  };
}
