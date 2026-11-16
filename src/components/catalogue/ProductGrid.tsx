import type { ProductView } from "@/types/catalogue";
import { ProductCard } from "./ProductCard";

const GRID = "grid grid-cols-1 gap-5 min-[560px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";
const FEATURED_GRID = "grid grid-cols-1 gap-5 min-[560px]:grid-cols-2 lg:grid-cols-4";

export function ProductGrid({ products, className }: { products: ProductView[]; className?: string }) {
  return (
    <ul className={className ?? GRID}>
      {products.map((p) => (
        <li key={p.slug}>
          <ProductCard product={p} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Home-page grid with one wide lead product. The lead takes two columns, so with 7 products it fills a
 * 4-column grid exactly on large screens. Below that it falls back to the regular grid.
 */
export function FeaturedGrid({ products }: { products: ProductView[] }) {
  const [lead, ...rest] = products;
  if (!lead) return null;
  return (
    <ul className={FEATURED_GRID}>
      <li className="min-[560px]:col-span-2">
        <ProductCard product={lead} variant="feature" artwork="flat" />
      </li>
      {rest.map((p) => (
        <li key={p.slug}>
          <ProductCard product={p} artwork="flat" />
        </li>
      ))}
    </ul>
  );
}
