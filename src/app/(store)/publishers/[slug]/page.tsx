import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ChevronRight } from "lucide-react";
import { Pagination } from "@/components/catalogue/Pagination";
import { ProductGrid } from "@/components/catalogue/ProductGrid";
import { PageHeader } from "@/components/layout/PageHeader";
import { getPublisherEntries, parseQuery, queryProducts } from "@/lib/catalogue";
import { breadcrumbJsonLd, jsonLdString, listingSeo, metaDescription } from "@/lib/seo";
import { site } from "@/lib/site";
import { loadConfig } from "@/server/commerce/config";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// No generateStaticParams: with Cache Components it must return at least one real param, which a catalogue that may
// have no publishers (or be unreachable) at build time cannot guarantee. Publisher pages render on demand.

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const entry = (await getPublisherEntries()).find((p) => p.slug === slug);
  if (!entry) return {};
  const seo = listingSeo(`/publishers/${entry.slug}`, { page: parseQuery(await searchParams).page });
  const title = `${entry.name} software licences`;
  const description = metaDescription(`${entry.description} ${entry.productCount} ${entry.productCount === 1 ? "product" : "products"} in the catalogue, with the licence type, term and platform stated up front.`);
  return { title, description, alternates: { canonical: seo.canonical }, openGraph: { type: "website", title, description, url: seo.canonical, siteName: site.name } };
}

// Reading params and searchParams inside <Suspense>, as the product page does.
export default function PublisherPage(props: Props) {
  return (
    <div className="store-container pb-16">
      <Suspense fallback={<div className="min-h-svh rounded-store bg-surface-muted" aria-hidden />}>
        <Publisher {...props} />
      </Suspense>
    </div>
  );
}

async function Publisher({ params, searchParams }: Props) {
  const { slug } = await params;
  const entry = (await getPublisherEntries()).find((p) => p.slug === slug);
  if (!entry) notFound();
  const result = await queryProducts({ ...parseQuery(await searchParams), publisher: entry.slug, category: undefined, q: undefined, sort: "name-asc" });
  const crumbs = breadcrumbJsonLd([{ name: "Home", path: "/" }, { name: "Publishers", path: "/publishers" }, { name: entry.name, path: `/publishers/${entry.slug}` }], loadConfig(process.env).siteUrl);
  return (
    <>
      {crumbs && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(crumbs) }} />}
      <nav aria-label="Breadcrumb" className="pt-6 text-sm text-fg-muted">
        <ol className="flex flex-wrap items-center gap-1">
          <li><Link href="/publishers" className="hover:text-fg hover:underline">Publishers</Link></li>
          <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
          <li aria-current="page" className="text-fg">{entry.name}</li>
        </ol>
      </nav>
      <PageHeader title={entry.name}>
        {entry.description} {entry.productCount} {entry.productCount === 1 ? "product" : "products"} in the catalogue. Prices {site.priceNote}.
      </PageHeader>
      <div className="space-y-5 pt-6">
        <h2 className="sr-only">Products</h2>
        <ProductGrid products={result.items} />
        <Pagination query={result.query} page={result.page} pageCount={result.pageCount} basePath={`/publishers/${entry.slug}`} />
      </div>
    </>
  );
}
