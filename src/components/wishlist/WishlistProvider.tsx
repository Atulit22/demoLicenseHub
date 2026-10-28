"use client";

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { useProductLookup } from "@/lib/useProductLookup";
import { wishlistStore } from "@/lib/wishlist/browserStore";
import { EMPTY_WISHLIST } from "@/lib/wishlist/store";

/**
 * React binding for the wishlist. All rules live in lib/wishlist; this file only connects them to
 * React and, through the server lookup, to the catalogue. Components talk to useWishlist(), never to storage,
 * so the visual layer can be replaced without touching the logic.
 */
export interface WishlistApi {
  /** False during server rendering and hydration; true once the stored wishlist has been read. */
  ready: boolean;
  /** Saved product ids, most recently saved first. Ids the server no longer knows are pruned once looked up. */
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

export function WishlistProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(wishlistStore.subscribe, wishlistStore.getState, () => EMPTY_WISHLIST);
  const ready = useSyncExternalStore(noopSubscribe, () => true, () => false);

  // Forget products the server says no longer exist (only after a complete answer).
  const { products, settled } = useProductLookup(state);
  useEffect(() => {
    if (settled && state.length > 0) wishlistStore.prune(new Set(products.map((p) => p.id)));
  }, [settled, state, products]);

  const api = useMemo<WishlistApi>(() => {
    const ids = [...state].reverse();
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
  }, [state, ready]);

  return <WishlistContext.Provider value={api}>{children}</WishlistContext.Provider>;
}

export function useWishlist(): WishlistApi {
  const ctx = useContext(WishlistContext);
  if (!ctx) throw new Error("useWishlist must be used inside <WishlistProvider>");
  return ctx;
}
