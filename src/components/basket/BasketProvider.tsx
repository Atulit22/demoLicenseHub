"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { basketStore } from "@/lib/basket/browserStore";
import { priceBasket, type BasketLine } from "@/lib/basket/pricing";
import { EMPTY_BASKET, getItemCount as countIn, getItemQuantity as quantityIn } from "@/lib/basket/store";
import { toBasketProduct } from "@/lib/format";
import { useProductLookup } from "@/lib/useProductLookup";
import type { BasketProduct } from "@/types/catalogue";

/**
 * React binding for the basket. All rules live in lib/basket; this file only connects them to
 * React (useSyncExternalStore), resolves the stored product ids to catalogue products through the
 * server lookup (the browser never holds the whole catalogue), and holds the drawer's open/closed UI state. Components talk to useBasket() and never to storage.
 */
export interface BasketApi {
  /** False during server rendering and hydration, and until the products in the basket have been looked up. */
  ready: boolean;
  lines: BasketLine<BasketProduct>[];
  itemCount: number;
  /** Excluding VAT. VAT is worked out at checkout, which is a later phase. */
  subtotalCents: number;
  addItem(productId: string, quantity?: number): void;
  removeItem(productId: string): void;
  updateQuantity(productId: string, quantity: number): void;
  clearBasket(): void;
  getItemQuantity(productId: string): number;
  getItemCount(): number;
  getSubtotal(): number;
  isOpen: boolean;
  openDrawer(): void;
  closeDrawer(): void;
}

const BasketContext = createContext<BasketApi | null>(null);

const noopSubscribe = () => () => {};

export function BasketProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(basketStore.subscribe, basketStore.getState, () => EMPTY_BASKET);
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [isOpen, setOpen] = useState(false);

  const ids = useMemo(() => state.items.map((i) => i.productId), [state]);
  const { products, settled } = useProductLookup(ids);
  // Only orderable products can sit in the basket: a saved line for something that cannot be ordered
  // (unpriced, unconfirmed or out of stock) is dropped like an unknown id, never totalled at 0.
  const catalogue = useMemo(() => new Map<string, BasketProduct>(products.map(toBasketProduct).filter((p) => p.purchasable).map((p) => [p.id, p])), [products]);
  const ready = hydrated && settled;

  // Forget products the server says no longer exist. Only after a complete answer: a failed or
  // pending lookup must never empty the basket.
  useEffect(() => {
    if (settled && ids.length > 0) basketStore.prune(new Set(catalogue.keys()));
  }, [settled, ids, catalogue]);

  const priced = useMemo(() => priceBasket(state, catalogue), [state, catalogue]);
  const openDrawer = useCallback(() => setOpen(true), []);
  const closeDrawer = useCallback(() => setOpen(false), []);

  const api = useMemo<BasketApi>(
    () => ({
      ready,
      lines: priced.lines,
      // Until the lookup finishes, count the stored units so the header badge does not flicker to 0.
      itemCount: settled ? priced.itemCount : countIn(state),
      subtotalCents: priced.subtotalCents,
      addItem: (id, quantity) => basketStore.addItem(id, quantity),
      removeItem: (id) => basketStore.removeItem(id),
      updateQuantity: (id, q) => basketStore.updateQuantity(id, q),
      clearBasket: () => basketStore.clearBasket(),
      getItemQuantity: (id) => quantityIn(state, id),
      getItemCount: () => (settled ? priced.itemCount : countIn(state)),
      getSubtotal: () => priced.subtotalCents,
      isOpen,
      openDrawer,
      closeDrawer,
    }),
    [ready, settled, priced, state, isOpen, openDrawer, closeDrawer],
  );

  return <BasketContext.Provider value={api}>{children}</BasketContext.Provider>;
}

export function useBasket(): BasketApi {
  const ctx = useContext(BasketContext);
  if (!ctx) throw new Error("useBasket must be used inside <BasketProvider>");
  return ctx;
}
