import { ProductCard } from "@/components/catalogue/ProductCard";
import type { ProductView } from "@/types/catalogue";

/**
 * One product of the home "Software licences" shelf. Same marketplace card as every listing, but the artwork is always
 * the 3D software box: the "auto" default would fall back to flat 2D for Windows and Productivity products, which is
 * reserved for Featured products and those category pages.
 */
export function CatalogueShelfCard({ product }: { product: ProductView }) {
  return <ProductCard product={product} artwork="box" />;
}
