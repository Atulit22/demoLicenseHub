import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { Suspense } from "react";
import { ChevronRight } from "lucide-react";
import { BackToCatalogue } from "@/components/catalogue/BackToCatalogue";
import { ProductDetails } from "@/components/catalogue/ProductDetails";
import { getStaticProductSlugs, resolveProductSlug } from "@/lib/catalogue";

type Props = { params: Promise<{ slug: string }> };

// Only the first slice of the catalogue is prerendered at build time; every other slug renders on demand
// (dynamicParams defaults to true), so build time does not grow with the catalogue.
export async function generateStaticParams() {
  // The database may be unreachable while building; every slug then renders on demand.
  try {
    return (await getStaticProductSlugs()).map((slug) => ({ slug }));
  } catch {
    return [];
  }
}

export async function generateMetadata({ params }: Props) {
  const resolved = await resolveProductSlug((await params).slug);
  const product = resolved?.product;
  return product ? { title: product.name, description: product.description?.slice(0, 200) } : {};
}

// Reading params inside <Suspense> keeps navigation instant under Cache Components. (Reading it
// before the boundary raises a dev-time "instant navigation" error and does not change the HTTP
// status of unknown slugs, which stay 200 with the branded not-found page and noindex.)
export default function ProductPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="store-container py-10"><div className="h-96 rounded-store bg-surface-muted" aria-hidden /></div>}>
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

  return (
    <div className="store-container pb-16 pt-6">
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
