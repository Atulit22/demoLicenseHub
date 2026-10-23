"use client";

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { wishlistStore } from "@/lib/wishlist/browserStore";
import { EMPTY_WISHLIST } from "@/lib/wishlist/store";

/**
 * React binding for the wishlist. All rules live in lib/wishlist; this file only connects them to
 * React and to the set of valid catalogue slugs. Components talk to useWishlist(), never to storage,
 * so the visual layer can be replaced without touching the logic.
 */
export interface WishlistApi {
  /** False during server rendering and hydration; true once the stored wishlist has been read. */
  ready: boolean;
  /** Saved product slugs that exist in the catalogue, most recently saved first. */
  ids: readonly string[];
  count: number;
  isInWishlist(productId: string): boolean;
  addToWishlist(productId: string): void;
  removeFromWishlist(productId: string): void;
  toggleWishlist(productId: string): void;
  getWishlistCount(): number;
  clearWishlist(): void;
}

const WishlistContext = createContext<WishlistApi | null>(null);

const noopSubscribe = () => () => {};

export function WishlistProvider({ productIds, children }: { productIds: string[]; children: ReactNode }) {
  const valid = useMemo(() => new Set(productIds), [productIds]);
  const state = useSyncExternalStore(wishlistStore.subscribe, wishlistStore.getState, () => EMPTY_WISHLIST);
  const ready = useSyncExternalStore(noopSubscribe, () => true, () => false);

  // Forget products that no longer exist in the catalogue.
  useEffect(() => {
    wishlistStore.prune(valid);
  }, [valid]);

  const api = useMemo<WishlistApi>(() => {
    const ids = state.filter((id) => valid.has(id)).reverse();
    return {
      ready,
      ids,
      count: ids.length,
      isInWishlist: (id) => ids.includes(id),
      addToWishlist: (id) => wishlistStore.add(id),
      removeFromWishlist: (id) => wishlistStore.remove(id),
      toggleWishlist: (id) => wishlistStore.toggle(id),
      getWishlistCount: () => ids.length,
      clearWishlist: () => wishlistStore.clear(),
    };
  }, [state, valid, ready]);

  return <WishlistContext.Provider value={api}>{children}</WishlistContext.Provider>;
}

export function useWishlist(): WishlistApi {
  const ctx = useContext(WishlistContext);
  if (!ctx) throw new Error("useWishlist must be used inside <WishlistProvider>");
  return ctx;
}
