import { SHELF_TABS } from "@/lib/home/shelfTabs";
import { getShelfProducts } from "@/lib/catalogue";
import { Section } from "@/components/layout/Section";
import { SectionHeader } from "@/components/layout/SectionHeader";
import { CatalogueShelf, CatalogueShelfSkeleton, type ShelfTab } from "@/components/home/CatalogueShelf";

// Products per tab: one bounded query each, run in parallel. Every tab always exists; an empty one shows its empty state.
const PER_TAB = 12;

/** Server wrapper: PostgreSQL -> storefront catalogue repository -> shelf. Tab rules live in lib/home/shelfTabs.ts. */
export async function HomeCatalogueShelf() {
  const tabs: ShelfTab[] = await Promise.all(
    SHELF_TABS.map(async (t) => ({ id: t.id, label: t.label, href: t.href, products: await getShelfProducts(t.spec, PER_TAB) })),
  );

  return (
    <Section tight>
      <SectionHeader centered title="Software licences" description="Browse by category. Prices exclude VAT; reference products are listed for information and cannot be ordered yet." />
      <CatalogueShelf tabs={tabs} />
    </Section>
  );
}

/** Fallback for the shelf's own Suspense boundary, so the hero does not wait for the eight tab queries. */
export function HomeCatalogueShelfFallback() {
  return (
    <Section tight>
      <SectionHeader centered title="Software licences" />
      <CatalogueShelfSkeleton />
    </Section>
  );
}
