"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { basketStore } from "@/lib/basket/browserStore";
import { priceBasket, type BasketLine } from "@/lib/basket/pricing";
import { EMPTY_BASKET, getItemQuantity as quantityIn } from "@/lib/basket/store";
import type { BasketProduct } from "@/types/catalogue";

/**
 * React binding for the basket. All rules live in lib/basket; this file only connects them to
 * React (useSyncExternalStore), joins the stored references to catalogue products, and holds the
 * drawer's open/closed UI state. Components talk to useBasket() and never to storage.
 */
export interface BasketApi {
  /** False during server rendering and hydration; true once the stored basket has been read. */
  ready: boolean;
  lines: BasketLine<BasketProduct>[];
  itemCount: number;
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
  addItem(productId: string): void;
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

export function BasketProvider({ products, children }: { products: BasketProduct[]; children: ReactNode }) {
  const catalogue = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const state = useSyncExternalStore(basketStore.subscribe, basketStore.getState, () => EMPTY_BASKET);
  const ready = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [isOpen, setOpen] = useState(false);

  // Forget products that no longer exist in the catalogue.
  useEffect(() => {
    basketStore.prune(new Set(catalogue.keys()));
  }, [catalogue]);

  const priced = useMemo(() => priceBasket(state, catalogue), [state, catalogue]);
  const openDrawer = useCallback(() => setOpen(true), []);
  const closeDrawer = useCallback(() => setOpen(false), []);

  const api = useMemo<BasketApi>(
    () => ({
      ready,
      lines: priced.lines,
      itemCount: priced.itemCount,
      subtotalCents: priced.subtotalCents,
      vatCents: priced.vatCents,
      totalCents: priced.totalCents,
      addItem: (id) => basketStore.addItem(id),
      removeItem: (id) => basketStore.removeItem(id),
      updateQuantity: (id, q) => basketStore.updateQuantity(id, q),
      clearBasket: () => basketStore.clearBasket(),
      getItemQuantity: (id) => quantityIn(state, id),
      getItemCount: () => priced.itemCount,
      getSubtotal: () => priced.subtotalCents,
      isOpen,
      openDrawer,
      closeDrawer,
    }),
    [ready, priced, state, isOpen, openDrawer, closeDrawer],
  );

  return <BasketContext.Provider value={api}>{children}</BasketContext.Provider>;
}

export function useBasket(): BasketApi {
  const ctx = useContext(BasketContext);
  if (!ctx) throw new Error("useBasket must be used inside <BasketProvider>");
  return ctx;
}
