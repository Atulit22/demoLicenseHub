import type { ProductView } from "@/types/catalogue";
import { ProductCard } from "./ProductCard";

export function ProductGrid({ products }: { products: ProductView[] }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {products.map((p) => (
        <li key={p.slug}>
          <ProductCard product={p} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Home-page grid with one wide lead product. With 7 products it fills a 4-column grid exactly:
 * [lead lead · ·] / [· · · ·]. Below the lg breakpoint it falls back to a regular grid.
 */
export function FeaturedGrid({ products }: { products: ProductView[] }) {
  const [lead, ...rest] = products;
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <li className="sm:col-span-2">
        <ProductCard product={lead} variant="feature" />
      </li>
      {rest.map((p) => (
        <li key={p.slug}>
          <ProductCard product={p} />
        </li>
      ))}
    </ul>
  );
}
