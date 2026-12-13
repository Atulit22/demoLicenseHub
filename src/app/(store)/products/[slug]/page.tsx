import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { Suspense } from "react";
import { ChevronRight } from "lucide-react";
import { BackToCatalogue } from "@/components/catalogue/BackToCatalogue";
import { ProductDetails } from "@/components/catalogue/ProductDetails";
import { resolveProductSlug } from "@/lib/catalogue";
import { breadcrumbJsonLd, jsonLdString, metaDescription, productJsonLd } from "@/lib/seo";
import { loadConfig } from "@/server/commerce/config";

type Props = { params: Promise<{ slug: string }> };

// No generateStaticParams: with Cache Components it must return at least one real param, which a catalogue that may
// be empty (or unreachable) at build time cannot guarantee. Product pages therefore render on demand from PostgreSQL.

export async function generateMetadata({ params }: Props) {
  const resolved = await resolveProductSlug((await params).slug);
  const product = resolved?.product;
  if (!product) return {};
  const description = metaDescription(product.description);
  // One canonical URL per product, so filtered and sorted listings and old slugs do not count as duplicates; and share-card tags (audit U21, U22).
  const canonical = `/products/${resolved.redirectTo ?? product.slug}`;
  return {
    title: product.name,
    description,
    alternates: { canonical },
    openGraph: { type: "website", title: product.name, description, url: canonical, siteName: "Tresbizz", ...(product.image ? { images: [{ url: product.image.src, alt: product.image.alt }] } : {}) },
  };
}

// Reading params inside <Suspense> keeps navigation instant under Cache Components. (Reading it
// before the boundary raises a dev-time "instant navigation" error and does not change the HTTP
// status of unknown slugs, which stay 200 with the branded not-found page and noindex.)
export default function ProductPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="store-container py-10"><div className="min-h-svh rounded-store bg-surface-muted" aria-hidden /></div>}>
      <Product params={params} />
    </Suspense>
  );
}

async function Product({ params }: Props) {
  const resolved = await resolveProductSlug((await params).slug);
  if (!resolved) notFound();
  // An old slug (after a rename) lands on the current URL.
  if (resolved.redirectTo) permanentRedirect(`/products/${resolved.redirectTo}`);
  const { product } = resolved;
  const siteUrl = loadConfig(process.env).siteUrl;
  const jsonLd = productJsonLd(product, siteUrl);
  const crumbs = breadcrumbJsonLd(
    [
      { name: "Home", path: "/" },
      { name: product.category.name, path: `/products?category=${product.category.slug}` },
      ...(product.subcategory ? [{ name: product.subcategory.name, path: `/products?category=${product.category.slug}&subcategory=${product.subcategory.slug}` }] : []),
      { name: product.name, path: `/products/${product.slug}` },
    ],
    siteUrl,
  );

  return (
    <div className="store-container pb-16 pt-6">
      {/* Structured data (audit U23): serialised with "<" escaped, and an Offer only for a Tresbizz-priced, in-stock product (lib/seo.ts). */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(jsonLd) }} />
      {crumbs && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(crumbs) }} />}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
      <BackToCatalogue />
      <nav aria-label="Breadcrumb" className="text-sm text-fg-muted sm:border-l sm:border-line sm:pl-6">
        <ol className="flex flex-wrap items-center gap-1">
          <li><Link href="/" className="hover:text-fg hover:underline">Home</Link></li>
          <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
          <li><Link href={`/products?category=${product.category.slug}`} className="hover:text-fg hover:underline">{product.category.name}</Link></li>
          {product.subcategory && (
            <>
              <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
              <li><Link href={`/products?category=${product.category.slug}&subcategory=${product.subcategory.slug}`} className="hover:text-fg hover:underline">{product.subcategory.name}</Link></li>
            </>
          )}
          <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
          <li aria-current="page" className="text-fg">{product.name}</li>
        </ol>
      </nav>
      </div>
      <ProductDetails product={product} />
    </div>
  );
}
