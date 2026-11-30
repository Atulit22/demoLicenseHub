// Structured data (schema.org JSON-LD) for the public pages. Pure functions, no framework imports, so they are unit-tested.
//
// Rules (audit U23 / S12):
//   - An Offer is described ONLY for a product that Tresbizz itself prices and that is in stock. A reference product (a publisher's list price kept
//     for information, or no price at all) gets a Product block with no Offer: it is not for sale, and search engines must not be told it is.
//   - The price is stated EXCLUDING VAT (that is how this storefront shows it); the Offer says so with valueAddedTaxIncluded: false.
//   - The result is injected into a <script> tag, so it is serialised with every "<" escaped (jsonLdString): a product name such as
//     "</script><script>..." can never close the tag.

import type { ProductView } from "@/types/catalogue";

export interface ProductJsonLdInput extends Pick<ProductView, "name" | "slug" | "sku" | "description" | "priceCents" | "priceBasis" | "image"> {
  publisher: { name: string };
  availability: { status: string };
}

/** True when this product may be described as an Offer: a Tresbizz price, and in stock or low stock. */
export function isOffered(p: Pick<ProductJsonLdInput, "priceCents" | "priceBasis" | "availability">): boolean {
  return p.priceBasis === "licensehub" && p.priceCents !== null && p.priceCents > 0 && (p.availability.status === "in-stock" || p.availability.status === "low-stock");
}

export function productJsonLd(p: ProductJsonLdInput, siteUrl: string | null): Record<string, unknown> {
  const base = siteUrl ? siteUrl.replace(/\/$/, "") : null;
  const url = base ? `${base}/products/${encodeURIComponent(p.slug)}` : undefined;
  const image = p.image?.src ? (p.image.src.startsWith("/") ? (base ? `${base}${p.image.src}` : undefined) : p.image.src) : undefined;
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    ...(p.description ? { description: p.description.slice(0, 300) } : {}),
    ...(p.sku ? { sku: p.sku } : {}),
    brand: { "@type": "Brand", name: p.publisher.name },
    ...(image ? { image } : {}),
    ...(url ? { url } : {}),
    ...(isOffered(p)
      ? {
          offers: {
            "@type": "Offer",
            ...(url ? { url } : {}),
            priceCurrency: "EUR",
            price: ((p.priceCents as number) / 100).toFixed(2),
            priceSpecification: { "@type": "PriceSpecification", price: ((p.priceCents as number) / 100).toFixed(2), priceCurrency: "EUR", valueAddedTaxIncluded: false },
            availability: p.availability.status === "low-stock" ? "https://schema.org/LimitedAvailability" : "https://schema.org/InStock",
          },
        }
      : {}),
  };
}

/** JSON for a <script type="application/ld+json"> body: "<" (and the two line separators JavaScript treats as newlines) are escaped. */
export function jsonLdString(value: unknown): string {
  const BACKSLASH = String.fromCharCode(0x5c); // spelled out: a source-level unicode escape would be read as the character itself
  const escape = (hex: string) => BACKSLASH + "u" + hex;
  return JSON.stringify(value)
    .split("<").join(escape("003c"))
    .split(String.fromCharCode(0x2028)).join(escape("2028"))
    .split(String.fromCharCode(0x2029)).join(escape("2029"));
}
