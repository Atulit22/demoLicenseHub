"use client";

import Link from "next/link";
import { Heart } from "lucide-react";
import { useHydrated } from "@/lib/useHydrated";
import { useWishlist } from "./WishlistProvider";

/** Header entry for the wishlist. The count comes from the shared wishlist state. */
export function WishlistLink({ className }: { className?: string }) {
  const { count } = useWishlist();
  return (
    <Link href="/wishlist" aria-label={`Saved products, ${count} ${count === 1 ? "item" : "items"}`} className={className}>
      <Heart className="size-4" aria-hidden />
      <span className="hidden xl:inline">Saved</span>
      <span className="font-mono text-xs">({count})</span>
    </Link>
  );
}

/** Inline count for the mobile menu. */
export function WishlistMenuCount() {
  const { count } = useWishlist();
  const hydrated = useHydrated();
  return <span className="font-mono text-sm text-fg-subtle">({hydrated ? count : 0})</span>;
}
