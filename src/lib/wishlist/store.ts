// Wishlist domain and persistence. No React, no DOM requirement, no catalogue data.
// The wishlist stores nothing but catalogue slugs; names, prices and artwork always come from the
// catalogue. It is browser-local demo state, not a customer account feature.

export const WISHLIST_STORAGE_KEY = "licensehub-demo-wishlist-v1";
const MAX_ID_LENGTH = 120;
const MAX_ITEMS = 200;

/** Product slugs in the order they were saved (oldest first). */
export type WishlistState = readonly string[];

export const EMPTY_WISHLIST: WishlistState = Object.freeze([]) as WishlistState;

// ---------- pure operations (each returns a new state, or the same one when nothing changed) ----------

export const isInWishlist = (state: WishlistState, productId: string): boolean => state.includes(productId);

export const getWishlistCount = (state: WishlistState): number => state.length;

export function addToWishlist(state: WishlistState, productId: string): WishlistState {
  if (!productId || productId.length > MAX_ID_LENGTH || state.includes(productId) || state.length >= MAX_ITEMS) return state;
  return [...state, productId];
}

export const removeFromWishlist = (state: WishlistState, productId: string): WishlistState =>
  state.includes(productId) ? state.filter((id) => id !== productId) : state;

export const toggleWishlist = (state: WishlistState, productId: string): WishlistState =>
  state.includes(productId) ? removeFromWishlist(state, productId) : addToWishlist(state, productId);

export const clearWishlist = (state: WishlistState): WishlistState => (state.length === 0 ? state : EMPTY_WISHLIST);

/** Drops references to products that no longer exist in the catalogue. */
export function pruneUnknown(state: WishlistState, validIds: ReadonlySet<string>): WishlistState {
  const kept = state.filter((id) => validIds.has(id));
  return kept.length === state.length ? state : kept;
}

// ---------- serialisation (storage is untrusted input) ----------

export const serializeWishlist = (state: WishlistState): string => JSON.stringify(state);

/** Accepts anything: corrupt JSON, wrong shapes and duplicates never throw. */
export function parseWishlist(raw: string | null): WishlistState {
  if (!raw) return EMPTY_WISHLIST;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return EMPTY_WISHLIST;
  }
  if (!Array.isArray(data)) return EMPTY_WISHLIST;
  let state: WishlistState = EMPTY_WISHLIST;
  for (const entry of data) if (typeof entry === "string") state = addToWishlist(state, entry);
  return state;
}

// ---------- store: persistence + change notification ----------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WishlistStore {
  getState(): WishlistState;
  subscribe(listener: () => void): () => void;
  add(productId: string): void;
  remove(productId: string): void;
  toggle(productId: string): void;
  clear(): void;
  prune(validIds: ReadonlySet<string>): void;
}

/**
 * `storage` is null on the server (or when the browser blocks storage); the store then keeps the
 * wishlist in memory. State is read lazily on first access, never at import time, and getState()
 * returns the same object until something changes (what useSyncExternalStore needs).
 */
export function createWishlistStore(storage: StorageLike | null, key: string = WISHLIST_STORAGE_KEY): WishlistStore {
  let state: WishlistState | null = null;
  const listeners = new Set<() => void>();

  const load = (): WishlistState => {
    try {
      return parseWishlist(storage?.getItem(key) ?? null);
    } catch {
      return EMPTY_WISHLIST;
    }
  };
  const current = (): WishlistState => (state ??= load());
  const emit = () => listeners.forEach((l) => l());
  const commit = (next: WishlistState) => {
    if (next === current()) return;
    state = next;
    try {
      storage?.setItem(key, serializeWishlist(next));
    } catch {
      // storage full or blocked: the wishlist still works for this page view
    }
    emit();
  };

  // Keep several tabs in step.
  if (storage && typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key === key || e.key === null) {
        state = load();
        emit();
      }
    });
  }

  return {
    getState: current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add: (id) => commit(addToWishlist(current(), id)),
    remove: (id) => commit(removeFromWishlist(current(), id)),
    toggle: (id) => commit(toggleWishlist(current(), id)),
    clear: () => commit(clearWishlist(current())),
    prune: (ids) => commit(pruneUnknown(current(), ids)),
  };
}
