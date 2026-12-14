// Structured data (schema.org JSON-LD) for the public pages. Pure functions, no framework imports, so they are unit-tested.
//
// Rules (audit U23 / S12):
//   - An Offer is described ONLY for a product that Tresbizz itself prices and that is in stock. A reference product (a publisher's list price kept
//     for information, or no price at all) gets a Product block with no Offer: it is not for sale, and search engines must not be told it is.
//   - The price is stated EXCLUDING VAT (that is how this storefront shows it); the Offer says so with valueAddedTaxIncluded: false.
//   - The result is injected into a <script> tag, so it is serialised with every "<" escaped (jsonLdString): a product name such as
//     "</script><script>..." can never close the tag.

import type { ProductView } from "@/types/catalogue";
import { STORE_CURRENCY } from "./currency";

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
            priceCurrency: STORE_CURRENCY,
            price: ((p.priceCents as number) / 100).toFixed(2),
            priceSpecification: { "@type": "PriceSpecification", price: ((p.priceCents as number) / 100).toFixed(2), priceCurrency: STORE_CURRENCY, valueAddedTaxIncluded: false },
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

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Metadata and structured data added by the SEO workstream (LICENSEHUB_SEO_AUDIT.md). Pure functions, unit-tested in seo.test.ts.

/** A meta description of at most `max` characters: whitespace collapsed, cut at a word boundary, "…" when shortened. Empty input gives undefined. */
export function metaDescription(text: string | null | undefined, max = 155): string | undefined {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-–]+$/, "")}…`;
}

function origin(siteUrl: string | null): string | null {
  return siteUrl ? siteUrl.replace(/\/$/, "") : null;
}

/** schema.org BreadcrumbList. `items` run from the home page to the current page; a missing site URL gives no breadcrumb (item URLs must be absolute). */
export function breadcrumbJsonLd(items: { name: string; path: string }[], siteUrl: string | null): Record<string, unknown> | null {
  const base = origin(siteUrl);
  if (!base || items.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: `${base}${it.path}` })),
  };
}

/** The business as the site presents it. Only facts the owner has entered are included: nothing is invented (no address, no logo, no contact point unless supplied). */
export function organizationJsonLd(o: { name: string; legalName?: string | null; email?: string | null }, siteUrl: string | null): Record<string, unknown> | null {
  const base = origin(siteUrl);
  if (!base) return null;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: o.name,
    url: base,
    ...(o.legalName ? { legalName: o.legalName } : {}),
    ...(o.email ? { contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: o.email } } : {}),
  };
}

/** The site, with the catalogue search the storefront really has (`/products?q=`), so a search engine may offer a sitelinks search box. */
export function websiteJsonLd(name: string, siteUrl: string | null): Record<string, unknown> | null {
  const base = origin(siteUrl);
  if (!base) return null;
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name,
    url: base,
    potentialAction: { "@type": "SearchAction", target: { "@type": "EntryPoint", urlTemplate: `${base}/products?q={search_term_string}` }, "query-input": "required name=search_term_string" },
  };
}

/** Parameters that make a listing a distinct, worthwhile landing page; every other parameter only re-orders or narrows the same products. */
const LANDING_PARAMS = ["category", "subcategory", "publisher"] as const;
const NARROWING_PARAMS = ["q", "platform", "edition", "architecture", "availability", "region", "type"] as const;

export interface ListingSeo {
  /** Path (with query) of the canonical URL: landing parameters and the page number only. */
  canonical: string;
  /** false for internal search results and filter/sort combinations: crawlers may follow the links but must not index the page. */
  index: boolean;
}

/**
 * Indexing rules for a catalogue listing. /products, a category, a subcategory, a publisher and their numbered pages are landing pages: indexable, each
 * its own canonical. A text search, a facet filter or a non-default sort is a view of the same products: noindex, canonical to the landing page.
 */
export function listingSeo(basePath: string, query: object): ListingSeo {
  const q = query as Partial<Record<string, string | number | undefined>>;
  const p = new URLSearchParams();
  for (const k of LANDING_PARAMS) if (q[k]) p.set(k, String(q[k]));
  const page = Number(q.page);
  if (Number.isInteger(page) && page > 1) p.set("page", String(page));
  const narrowed = NARROWING_PARAMS.some((k) => q[k]) || (q.sort !== undefined && q.sort !== "featured");
  const qs = p.toString();
  return { canonical: qs ? `${basePath}?${qs}` : basePath, index: !narrowed };
}
