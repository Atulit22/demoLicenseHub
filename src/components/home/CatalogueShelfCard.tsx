import { ProductCard } from "@/components/catalogue/ProductCard";
import type { ProductView } from "@/types/catalogue";

/** One product of the home shelf. The shelf uses the same marketplace card as every listing, so the catalogue looks one way everywhere. */
export function CatalogueShelfCard({ product }: { product: ProductView }) {
  return <ProductCard product={product} />;
}
