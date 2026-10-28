"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { compareStore } from "@/lib/compare/browserStore";
import { EMPTY_COMPARE, MAX_COMPARE } from "@/lib/compare/store";
import { useProductLookup } from "@/lib/useProductLookup";

/**
 * React binding for the comparison list. All rules live in lib/compare; this file connects them to
 * React and, through the server lookup, to the catalogue, and holds the transient "limit reached" notice.
 * Components talk to useCompare(), never to storage.
 */
export interface CompareApi {
  /** False during server rendering and hydration; true once the stored list has been read. */
  ready: boolean;
  /** Compared product ids, in the order they were added. Ids the server no longer knows are pruned once looked up. */
  ids: readonly string[];
  count: number;
  max: number;
  isFull: boolean;
  isInCompare(productId: string): boolean;
  /** Returns false (and raises the notice) when the list is full. */
  addToCompare(productId: string): boolean;
  removeFromCompare(productId: string): void;
  toggleCompare(productId: string): void;
  getCompareCount(): number;
  getComparedProductIds(): readonly string[];
  clearCompare(): void;
  notice: string;
  dismissNotice(): void;
}

const CompareContext = createContext<CompareApi | null>(null);

const noopSubscribe = () => () => {};
const NOTICE_MS = 4500;
export const LIMIT_MESSAGE = `You can compare up to ${MAX_COMPARE} products. Remove a product to add another.`;

export function CompareProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(compareStore.subscribe, compareStore.getState, () => EMPTY_COMPARE);
  const ready = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Forget products the server says no longer exist (only after a complete answer).
  const { products, settled } = useProductLookup(state);
  useEffect(() => {
    if (settled && state.length > 0) compareStore.prune(new Set(products.map((p) => p.id)));
  }, [settled, state, products]);

  const dismissNotice = useCallback(() => {
    clearTimeout(timer.current);
    setNotice("");
  }, []);
  const showNotice = useCallback((message: string) => {
    clearTimeout(timer.current);
    setNotice(message);
    timer.current = setTimeout(() => setNotice(""), NOTICE_MS);
  }, []);

  const api = useMemo<CompareApi>(() => {
    const ids = state;
    const add = (id: string) => {
      if (ids.includes(id)) return true;
      const added = compareStore.add(id);
      if (!added) showNotice(LIMIT_MESSAGE);
      return added;
    };
    return {
      ready,
      ids,
      count: ids.length,
      max: MAX_COMPARE,
      isFull: ids.length >= MAX_COMPARE,
      isInCompare: (id) => ids.includes(id),
      addToCompare: add,
      removeFromCompare: (id) => {
        compareStore.remove(id);
        dismissNotice();
      },
      toggleCompare: (id) => (ids.includes(id) ? (compareStore.remove(id), dismissNotice()) : void add(id)),
      getCompareCount: () => ids.length,
      getComparedProductIds: () => ids,
      clearCompare: () => {
        compareStore.clear();
        dismissNotice();
      },
      notice,
      dismissNotice,
    };
  }, [state, ready, notice, showNotice, dismissNotice]);

  return <CompareContext.Provider value={api}>{children}</CompareContext.Provider>;
}

export function useCompare(): CompareApi {
  const ctx = useContext(CompareContext);
  if (!ctx) throw new Error("useCompare must be used inside <CompareProvider>");
  return ctx;
}
