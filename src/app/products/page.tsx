import { Suspense } from "react";
import { FilterBar } from "@/components/catalogue/FilterBar";
import { ProductGrid } from "@/components/catalogue/ProductGrid";
import { ButtonLink } from "@/components/ui/Button";
import { DemoNotice } from "@/components/layout/DemoNotice";
import { PageHeader } from "@/components/layout/PageHeader";
import { getCategoryOptions, getPublisherOptions, parseQuery, queryProducts } from "@/lib/catalogue";
import { site } from "@/lib/site";

export const metadata = { title: "Products" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

// The heading is static; everything driven by the URL streams in under <Suspense>.
export default function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="store-container pb-16">
      <PageHeader title="Products">
        Software licences. Filter by publisher, category, region and licence type.
      </PageHeader>
      <div className="space-y-5 pt-5">
        <DemoNotice />
        <Suspense fallback={<Skeleton />}>
          <Catalogue searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}

async function Catalogue({ searchParams }: { searchParams: SearchParams }) {
  const query = parseQuery(await searchParams);
  const results = queryProducts(query);
  const total = queryProducts({ sort: "featured" }).length;
  const categories = getCategoryOptions();
  const publishers = getPublisherOptions();
  const categoryName = categories.find((c) => c.slug === query.category)?.name;
  const publisherName = publishers.find((p) => p.slug === query.publisher)?.name;

  return (
    <>
      <FilterBar query={query} publishers={publishers} categories={categories} />
      <p className="text-sm text-fg-muted" aria-live="polite">
        Showing {results.length} of {total} products{categoryName ? <> in {categoryName}</> : null}{publisherName ? <> from {publisherName}</> : null}{query.q ? <> for “{query.q}”</> : null} · {site.priceNote}
      </p>
      {results.length > 0 ? (
        <ProductGrid products={results} />
      ) : (
        <div className="rounded-store border border-dashed border-line-strong bg-surface px-6 py-12 text-center">
          <p className="font-medium">No products match these filters</p>
          <p className="mt-1 text-sm text-fg-muted">Remove a filter or try a different search term.</p>
          <ButtonLink href="/products" variant="outline" className="mt-5">
            Clear all filters
          </ButtonLink>
        </div>
      )}
    </>
  );
}

function Skeleton() {
  return (
    <div className="space-y-5" aria-hidden>
      <div className="h-10 rounded-store-sm bg-surface-muted" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-72 rounded-store bg-surface-muted" />
        ))}
      </div>
    </div>
  );
}
