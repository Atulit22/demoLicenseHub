import { Suspense } from "react";
import { HomeCatalogueShelf, HomeCatalogueShelfFallback } from "./_home/HomeCatalogueShelf";
import { BrandStrip } from "@/components/catalogue/BrandStrip";
import { CategoryTiles } from "@/components/catalogue/CategoryTiles";
import { FeaturedGrid, ProductGrid } from "@/components/catalogue/ProductGrid";
import { HeroSlider, type BannerContent } from "@/components/catalogue/HeroSlider";
import { PublisherEditorial } from "@/components/catalogue/PublisherEditorial";
import { BrandStatement, HomeTrust } from "@/components/home/HomeTrust";
import { Section } from "@/components/layout/Section";
import { SectionHeader } from "@/components/layout/SectionHeader";
import { site } from "@/lib/site";
import { publisherLogos } from "@/lib/publisherLogos";
import { getCategoryEntries, getDeals, getFeaturedProducts, getPublisherEntries, getTopProductsByCategory, getTotalCount } from "@/lib/catalogue";

// Category shelves on the home page: this many categories, this many products each (one row on large screens).
const SHELVES = 4;
const SHELF_SIZE = 4;
const SHELF_GRID = "grid grid-cols-1 gap-5 min-[560px]:grid-cols-2 lg:grid-cols-4";

// The catalogue is read from PostgreSQL per request, so the page streams in under <Suspense>.
export default function Home() {
  return (
    <Suspense fallback={<div className="store-container py-10" aria-hidden><div className="h-96 rounded-store bg-surface-muted" /></div>}>
      <HomeContent />
    </Suspense>
  );
}

async function HomeContent() {
  const [categories, publishers, featured, total, deals] = await Promise.all([
    getCategoryEntries(),
    getPublisherEntries(),
    getFeaturedProducts(7),
    getTotalCount(),
    getDeals(4),
  ]);
  const shelves = await Promise.all(
    categories.slice(0, SHELVES).map(async (c) => ({ category: c, products: await getTopProductsByCategory(c.slug, SHELF_SIZE) })),
  );

  // Banners come from the catalogue: one brand banner, then one per category, in catalogue order.
  const heroBanners: BannerContent[] = [
    { id: "brand", eyebrow: site.name.toUpperCase(), headline: site.tagline, copy: "A software catalogue with the licence type, term and platform stated up front.", cta: { label: "Browse software", href: "/products" } },
    ...categories.slice(0, 3).map((c) => ({ id: c.slug, eyebrow: "EXPLORE", headline: c.name, copy: c.description, cta: { label: `Explore ${c.name.toLowerCase()}`, href: `/products?category=${c.slug}` } })),
  ];

  return (
    <>
      {/* 1. Hero. The h1 is the page's main heading for assistive tech and search. */}
      <h1 className="sr-only">{site.tagline} Browse {total} software products.</h1>
      <HeroSlider content={heroBanners} />

      {/* 1b. Category tabs over a horizontally scrolling product row, from the live catalogue */}
      <Suspense fallback={<HomeCatalogueShelfFallback />}>
        <HomeCatalogueShelf />
      </Suspense>

      {/* 1c. Publisher strip: each tile opens that publisher's products */}
      <BrandStrip publishers={publishers} logos={publisherLogos()} />

      {/* 2. Popular categories */}
      <Section tight>
        <SectionHeader title="Popular categories" href="/categories" linkLabel="All categories" />
        <CategoryTiles entries={categories} />
      </Section>

      {/* 3. Deals: only products with a genuine reduction, so the block is absent when there are none */}
      {deals.length > 0 && (
        <Section tone="surface" tight>
          <SectionHeader title="Deals" description="Products with a reduced price. Prices exclude VAT." href="/products" linkLabel="All products" />
          <ProductGrid products={deals} className={SHELF_GRID} />
        </Section>
      )}

      {/* 4. Featured software, with one lead product */}
      <Section tight>
        <SectionHeader title="Featured products" description="Prices exclude VAT." href="/products" linkLabel={`All ${total} products`} />
        <FeaturedGrid products={featured} />
      </Section>

      {/* 5. One shelf per category */}
      {shelves.map(({ category, products }, i) =>
        products.length === 0 ? null : (
          <Section key={category.slug} tone={i % 2 === 0 ? "surface" : "page"} tight>
            <SectionHeader title={category.name} description={category.description} href={`/products?category=${category.slug}`} linkLabel={`All ${category.productCount}`} />
            <ProductGrid products={products} className={SHELF_GRID} />
          </Section>
        ),
      )}

      {/* 6. Publishers */}
      <Section tone={SHELVES % 2 === 0 ? "surface" : "page"} tight>
        <PublisherEditorial entries={publishers} />
      </Section>

      {/* 7. Why LicenseHub (light), then the closing brand statement (dark) */}
      <HomeTrust />
      <BrandStatement />
    </>
  );
}
