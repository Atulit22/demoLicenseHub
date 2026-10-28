"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ProductView } from "@/types/catalogue";

/**
 * Resolves stored product ids to card data through /api/catalogue/lookup. The basket, wishlist and
 * compare lists keep only ids in the browser; this is how they get names and prices without the
 * server sending the whole catalogue. One module-level cache is shared by every component, so the
 * header, the drawer and a page asking for the same ids cause one request.
 */

const TTL_MS = 5 * 60_000;
const RETRY_MS = 5_000;
const CHUNK = 50;
const ENDPOINT = "/api/catalogue/lookup";

const cache = new Map<string, { product: ProductView | null; at: number }>(); // null = the server does not know this id
const inflight = new Set<string>();
const failed = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const emit = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const isFresh = (id: string, now: number) => {
  const e = cache.get(id);
  return e !== undefined && now - e.at < TTL_MS;
};

async function fetchChunk(ids: string[]): Promise<void> {
  ids.forEach((id) => inflight.add(id));
  try {
    const res = await fetch(`${ENDPOINT}?ids=${encodeURIComponent(ids.join(","))}`);
    if (!res.ok) throw new Error(`lookup failed: ${res.status}`);
    const { products } = (await res.json()) as { products: ProductView[] };
    const now = Date.now();
    const found = new Set(products.map((p) => p.id));
    products.forEach((p) => cache.set(p.id, { product: p, at: now }));
    ids.filter((id) => !found.has(id)).forEach((id) => cache.set(id, { product: null, at: now }));
  } catch {
    // Keep what we had, and try again shortly. A failed lookup must never look like "unknown product".
    ids.forEach((id) => failed.add(id));
    setTimeout(() => {
      ids.forEach((id) => failed.delete(id));
      emit();
    }, RETRY_MS);
  } finally {
    ids.forEach((id) => inflight.delete(id));
    emit();
  }
}

export interface ProductLookup {
  /** Known products, in the order of `ids`. */
  products: ProductView[];
  /** True once every id has an answer from the server (found or unknown). */
  settled: boolean;
}

export function useProductLookup(ids: readonly string[]): ProductLookup {
  const v = useSyncExternalStore(subscribe, () => version, () => 0);
  const key = ids.join("\n");

  useEffect(() => {
    const now = Date.now();
    const wanted = key ? key.split("\n") : [];
    const todo = wanted.filter((id) => !isFresh(id, now) && !inflight.has(id) && !failed.has(id));
    for (let i = 0; i < todo.length; i += CHUNK) void fetchChunk(todo.slice(i, i + CHUNK));
  }, [key, v]);

  // `v` is the cache version: the memo recomputes whenever any lookup completes.
  return useMemo(() => {
    const wanted = key ? key.split("\n") : [];
    return {
      products: wanted.flatMap((id) => cache.get(id)?.product ?? []),
      settled: wanted.every((id) => cache.has(id)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, v]);
}
