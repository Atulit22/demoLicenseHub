import Link from "next/link";
import { cx } from "@/lib/cx";
import type { CategoryDetail } from "@/types/catalogue";

/**
 * Category storefront header: name, description, family count and subcategory navigation. Data-driven
 * from the catalogue's categories, so every future top-level category gets the same page for free.
 * Counts are product families (one card per family), matching what the grid shows.
 */
export function CategoryHeader({ category, activeSubcategory }: { category: CategoryDetail; activeSubcategory?: string }) {
  const base = `/products?category=${category.slug}`;
  return (
    <section aria-labelledby="category-title" className="rounded-store border border-line bg-surface p-5">
      <h2 id="category-title" className="text-xl font-semibold tracking-tight">{category.name}</h2>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">{category.description}</p>
      <p className="mt-1 text-xs text-fg-subtle">{category.familyCount} {category.familyCount === 1 ? "product" : "products"} in this category</p>
      {category.subcategories.length > 0 && (
        <nav aria-label={`${category.name} subcategories`} className="mt-4">
          <ul className="flex flex-wrap gap-2">
            <Pill href={base} current={!activeSubcategory} label={`All ${category.name}`} count={category.familyCount} />
            {category.subcategories.map((s) => (
              <Pill key={s.slug} href={`${base}&subcategory=${s.slug}`} current={activeSubcategory === s.slug} label={s.name} count={s.familyCount} />
            ))}
          </ul>
        </nav>
      )}
    </section>
  );
}

function Pill({ href, label, count, current }: { href: string; label: string; count: number; current: boolean }) {
  return (
    <li>
      <Link
        href={href}
        aria-current={current ? "page" : undefined}
        className={cx(
          "inline-flex min-h-9 items-center gap-1.5 rounded-store-sm border px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
          current ? "border-primary bg-primary text-on-primary" : "border-line-strong bg-surface text-fg-muted hover:border-primary hover:text-primary",
        )}
      >
        {label}
        <span className={cx("text-xs tabular-nums", current ? "opacity-80" : "text-fg-subtle")}>{count}</span>
      </Link>
    </li>
  );
}
