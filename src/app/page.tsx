import { Ban, Check, FlaskConical, Library, Tag, type LucideIcon } from "lucide-react";
import { CategoryGrid } from "@/components/catalogue/CategoryGrid";
import { CategoryPills } from "@/components/catalogue/CategoryPills";
import { LicenceFinder } from "@/components/catalogue/LicenceFinder";
import { FeaturedGrid } from "@/components/catalogue/ProductGrid";
import { HeroVisual } from "@/components/catalogue/HeroVisual";
import { LicenceComparison } from "@/components/catalogue/LicenceComparison";
import { PublisherEditorial } from "@/components/catalogue/PublisherEditorial";
import { ButtonLink } from "@/components/ui/Button";
import { Section } from "@/components/layout/Section";
import { SectionHeader } from "@/components/layout/SectionHeader";
import { getCategoryEntries, getFeaturedProducts, getLicenceTypeCounts, getPublisherEntries, queryProducts } from "@/lib/catalogue";

const FACTS: Array<[LucideIcon, string, string]> = [
  [Library, "Sample catalogue", "Products and publishers are illustrative"],
  [Tag, "Illustrative pricing", "Shown as demo prices, excl. VAT"],
  [Ban, "Demo checkout", "Payments disabled, no real orders"],
  [FlaskConical, "Demo environment", "Not a live commercial service"],
];

const FINDER_POINTS = [
  "Filter by publisher, category, region and licence type",
  "Search across products and publishers",
  "Filters live in the URL, so a search can be shared",
];

export default function Home() {
  const categories = getCategoryEntries();
  const publishers = getPublisherEntries();
  const featured = getFeaturedProducts(7);
  const allProducts = queryProducts({ sort: "featured" });
  const total = allProducts.length;

  return (
    <>
      {/* 1. Hero: light, mostly flat, with a layered catalogue composition */}
      <Section tone="hero" tight>
        <div className="grid items-center gap-8 lg:grid-cols-[1.1fr_1fr] lg:gap-10">
          <div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-2 font-mono text-xs tracking-[0.08em] text-primary">
              SOFTWARE LICENCES · DEMO CATALOGUE
              <span className="border border-line-strong bg-surface px-1.5 py-0.5 text-fg-muted">DEMO · SAMPLE DATA</span>
            </p>
            <h1 className="mt-5 text-balance text-[2.5rem] font-bold leading-[1.05] tracking-tight sm:text-5xl lg:text-5xl xl:text-[3.25rem]">
              Digital software licences.
              <span className="block text-primary">Ready when you are.</span>
            </h1>
            <p className="mt-5 max-w-md text-lg text-fg-muted">Browse sample licences by publisher, category, licence type and region.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <ButtonLink href="/products" size="lg">Browse software</ButtonLink>
              <ButtonLink href="/categories" variant="outline" size="lg">Explore categories</ButtonLink>
            </div>
            <p className="mt-6 font-mono text-xs text-fg-subtle">
              {total} products · {categories.length} categories · {publishers.length} publishers · demo data
            </p>
          </div>
          <HeroVisual />
        </div>
      </Section>

      <div className="border-b border-line bg-surface">
        <ul className="store-container grid sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-line">
          {FACTS.map(([Icon, title, detail]) => (
            <li key={title} className="flex items-start gap-3 py-4 lg:px-5 lg:first:pl-0">
              <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
              <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="text-xs text-fg-muted">{detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {/* 2. Catalogue discovery: quick filters, then featured software with one lead product */}
      <Section>
        <SectionHeader eyebrow="THE CATALOGUE" title="Browse the catalogue" description="Jump straight to a category, or start from the featured software below." />
        <CategoryPills categories={categories} />
        <div className="mb-5 flex items-end justify-between gap-4">
          <h3 className="text-lg font-semibold tracking-tight">Featured software</h3>
          <p className="text-xs text-fg-subtle">Demo price · excl. VAT · Demo availability</p>
        </div>
        <FeaturedGrid products={featured} />
        <div className="mt-8 flex justify-center">
          <ButtonLink href="/products" variant="outline" size="lg">View all {total} products</ButtonLink>
        </div>
      </Section>

      {/* 3. Dark band: explains how discovery works, with interface fragments */}
      <Section tone="navy">
        <div className="grid items-start gap-12 lg:grid-cols-[0.85fr_1.15fr]">
          <div>
            <p className="font-mono text-xs tracking-[0.08em] text-bg/60">SEARCH AND COMPARE</p>
            <h2 className="mt-3 text-balance text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">Find the right licence, not just the right product.</h2>
            <p className="mt-4 max-w-md text-bg/75">
              Every listing states its licence type, term, region and device count, so options can be compared before you open them.
            </p>
            <ul className="mt-6 space-y-3 text-sm">
              {FINDER_POINTS.map((p) => (
                <li key={p} className="flex items-start gap-3 text-bg/90">
                  <Check className="mt-0.5 size-4 shrink-0 text-brand-orange" aria-hidden />
                  {p}
                </li>
              ))}
            </ul>
            <ButtonLink href="/products" variant="light" size="lg" className="mt-8">Open the catalogue</ButtonLink>
          </div>
          <LicenceFinder products={allProducts} />
        </div>
      </Section>

      {/* 4. Categories: compact icon tiles with two wide artwork tiles */}
      <Section tone="surface">
        <SectionHeader title="Browse by category" description="Eight sample categories. Wide tiles show the category's product artwork." href="/categories" linkLabel="All categories" />
        <CategoryGrid entries={categories} />
      </Section>

      {/* 5. Licence types as purchasing options */}
      <Section id="licence-types">
        <SectionHeader eyebrow="LICENCE TYPES" title="Choose how you license" description="The same three options apply to every listing, and each product states which one it is." />
        <LicenceComparison counts={getLicenceTypeCounts()} />
      </Section>

      {/* 6. Publishers: editorial directory */}
      <Section tone="surface">
        <PublisherEditorial entries={publishers} />
      </Section>

      {/* 7. Closing call to action */}
      <Section tone="navy">
        <div className="brand-gradient-bg absolute inset-x-0 top-0 h-0.5" aria-hidden />
        <div className="flex flex-col items-start justify-between gap-6 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Explore the sample catalogue</h2>
            <p className="mt-1 text-bg/75">Browse products, categories and publishers.</p>
          </div>
          <ButtonLink href="/products" variant="light" size="lg">View all products</ButtonLink>
        </div>
      </Section>
    </>
  );
}
