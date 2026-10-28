"use client";

import { useMemo } from "react";
import { ProductGrid } from "@/components/catalogue/ProductGrid";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useProductLookup } from "@/lib/useProductLookup";
import { useWishlist } from "./WishlistProvider";

/** Resolves the saved ids to catalogue products through the server lookup and renders them with the regular cards. */
export function WishlistView() {
  const { ready, ids, count, clearWishlist } = useWishlist();
  const { products, settled } = useProductLookup(ids);
  const saved = useMemo(() => {
    const byId = new Map(products.map((p) => [p.id, p]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }, [ids, products]);

  if (!ready || (count > 0 && !settled)) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-72 rounded-store bg-surface-muted" />
        ))}
      </div>
    );
  }

  if (count === 0) {
    return (
      <div className="rounded-store border border-dashed border-line-strong bg-surface px-6 py-12 text-center">
        <p className="font-medium">No saved products yet</p>
        <p className="mt-1 text-sm text-fg-muted">Save software you want to compare or purchase later.</p>
        <ButtonLink href="/products" className="mt-5">
          Browse software
        </ButtonLink>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-muted" aria-live="polite">
          {count} saved {count === 1 ? "product" : "products"} · most recently saved first
        </p>
        <Button type="button" variant="outline" onClick={clearWishlist}>
          Clear all
        </Button>
      </div>
      <ProductGrid products={saved} />
    </>
  );
}
