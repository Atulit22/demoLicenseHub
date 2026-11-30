import { Suspense } from "react";
import { CategoryHeader } from "@/components/catalogue/CategoryHeader";
import { FilterBar } from "@/components/catalogue/FilterBar";
import { Pagination } from "@/components/catalogue/Pagination";
import { ProductGrid } from "@/components/catalogue/ProductGrid";
import { ButtonLink } from "@/components/ui/Button";
import { PageHeader } from "@/components/layout/PageHeader";
import { getCategoryDetail, getCategoryOptions, getFilterFacets, getPublisherOptions, parseQuery, queryProducts } from "@/lib/catalogue";
import { site } from "@/lib/site";

export const metadata = { title: "Products" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

// The heading is static; everything driven by the URL streams in under <Suspense>.
export default function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="store-container pb-16">
      <PageHeader title="Products">
        Software licences. Filter by publisher, category and platform.
      </PageHeader>
      <div className="space-y-5 pt-5">
        <Suspense fallback={<Skeleton />}>
          <Catalogue searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}

async function Catalogue({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const requested = parseQuery(params);
  const result = await queryProducts(requested);
  // `query` is what was actually applied: unknown filters dropped, page clamped into range.
  const { items: shown, query, page, pageSize, pageCount } = result;
  // Facets follow the applied category, so filters offer only values that exist in it.
  const [categories, allPublishers, facets, category] = await Promise.all([
    getCategoryOptions(),
    getPublisherOptions(),
    getFilterFacets({ category: query.category }),
    query.category ? getCategoryDetail(query.category) : null,
  ]);
  const publishers = query.category ? facets.publishers : allPublishers;
  // The repository drops a publisher it does not know, which would list every product. A visitor who asked for one publisher must not be shown all of them:
  // that is an empty result that says so.
  const unknownPublisher = requested.publisher && !allPublishers.some((p) => p.slug === requested.publisher) ? requested.publisher : null;
  const results = unknownPublisher ? [] : shown;
  const first = (page - 1) * pageSize + 1;
  const range = unknownPublisher ? "0" : pageCount > 1 ? `${first}–${first + results.length - 1} of ${result.total}` : `${result.total}`; // "6 of 49" read as 49 matches; the count of what matches is all that is stated (audit U10)
  const categoryName = categories.find((c) => c.slug === query.category)?.name;
  const publisherName = publishers.find((p) => p.slug === query.publisher)?.name;
  const subcategoryName = facets.subcategories.find((s) => s.slug === query.subcategory)?.name;

  return (
    <>
      {category && <CategoryHeader category={category} activeSubcategory={query.subcategory} />}
      <FilterBar query={query} publishers={publishers} categories={categories} facets={facets} />
      <p className="text-sm text-fg-muted" aria-live="polite">
        Showing {range} products{categoryName ? <> in {categoryName}</> : null}{subcategoryName ? <> › {subcategoryName}</> : null}{query.edition ? <> · {query.edition}</> : null}{query.architecture ? <> · {query.architecture}</> : null}{query.availability ? <> · {query.availability === "orderable" ? "available to order" : "reference only"}</> : null}{query.platform ? <> for {query.platform}</> : null}{publisherName ? <> from {publisherName}</> : null}{query.q ? <> for “{query.q}”</> : null} · Prices {site.priceNote}
      </p>
      {results.length > 0 ? (
        <>
          <h2 className="sr-only">Results</h2>
          <ProductGrid products={results} />
          <Pagination query={query} page={page} pageCount={pageCount} />
        </>
      ) : (
        <div className="rounded-store border border-dashed border-line-strong bg-surface px-6 py-12 text-center">
          <p className="font-medium">{unknownPublisher ? "No products from this publisher yet" : "No products match these filters"}</p>
          <p className="mt-1 text-sm text-fg-muted">
            {unknownPublisher ? "We do not list a publisher with that name in the catalogue yet. Browse all products or pick a publisher from the filter." : "Remove a filter or try a different search term."}
          </p>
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
