// Basket domain and persistence. No React, no DOM requirement, no catalogue data.
// The basket only stores product references and quantities; names, prices and artwork always come
// from the catalogue, so they can never go stale in storage.

export const BASKET_STORAGE_KEY = "licensehub-demo-basket-v1";
export const MAX_QUANTITY = 99;

export interface BasketItem {
  readonly productId: string; // the catalogue slug
  readonly quantity: number;
}

export interface BasketState {
  readonly items: readonly BasketItem[];
}

export const EMPTY_BASKET: BasketState = Object.freeze({ items: Object.freeze([]) as readonly BasketItem[] });

// ---------- pure operations (each returns a new state, or the same one when nothing changed) ----------

/** A whole number from 1 to MAX_QUANTITY, or null when the input is not a usable quantity. */
export function normaliseQuantity(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const whole = Math.trunc(value);
  return whole < 1 ? null : Math.min(whole, MAX_QUANTITY);
}

export function addItem(state: BasketState, productId: string, quantity = 1): BasketState {
  const add = normaliseQuantity(quantity);
  if (!productId || add === null) return state;
  const existing = state.items.find((i) => i.productId === productId);
  if (!existing) return { items: [...state.items, { productId, quantity: add }] };
  const next = Math.min(existing.quantity + add, MAX_QUANTITY);
  if (next === existing.quantity) return state;
  return { items: state.items.map((i) => (i.productId === productId ? { ...i, quantity: next } : i)) };
}

export function removeItem(state: BasketState, productId: string): BasketState {
  return state.items.some((i) => i.productId === productId) ? { items: state.items.filter((i) => i.productId !== productId) } : state;
}

/** Sets an exact quantity. Below 1 removes the item; a non-numeric value changes nothing. */
export function updateQuantity(state: BasketState, productId: string, quantity: number): BasketState {
  if (typeof quantity !== "number" || !Number.isFinite(quantity)) return state;
  const next = normaliseQuantity(quantity);
  if (next === null) return removeItem(state, productId);
  const existing = state.items.find((i) => i.productId === productId);
  if (!existing || existing.quantity === next) return state;
  return { items: state.items.map((i) => (i.productId === productId ? { ...i, quantity: next } : i)) };
}

export const clearBasket = (state: BasketState): BasketState => (state.items.length === 0 ? state : EMPTY_BASKET);

export const getItemQuantity = (state: BasketState, productId: string): number => state.items.find((i) => i.productId === productId)?.quantity ?? 0;

/** Total units across all lines (2 + 1 = 3), not the number of distinct products. */
export const getItemCount = (state: BasketState): number => state.items.reduce((sum, i) => sum + i.quantity, 0);

/** Drops references to products that no longer exist in the catalogue. */
export function pruneUnknown(state: BasketState, validIds: ReadonlySet<string>): BasketState {
  const kept = state.items.filter((i) => validIds.has(i.productId));
  return kept.length === state.items.length ? state : { items: kept };
}

// ---------- serialisation (storage is untrusted input) ----------

export const serializeBasket = (state: BasketState): string => JSON.stringify({ items: state.items });

/** Accepts anything: corrupt JSON, wrong shapes, bad quantities and duplicates never throw. */
export function parseBasket(raw: string | null): BasketState {
  if (!raw) return EMPTY_BASKET;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return EMPTY_BASKET;
  }
  const list = typeof data === "object" && data !== null ? (data as { items?: unknown }).items : null;
  if (!Array.isArray(list)) return EMPTY_BASKET;
  let state: BasketState = EMPTY_BASKET;
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { productId, quantity } = entry as { productId?: unknown; quantity?: unknown };
    if (typeof productId === "string" && productId.length > 0 && productId.length <= 120) state = addItem(state, productId, normaliseQuantity(quantity) ?? 0);
  }
  return state;
}

// ---------- store: persistence + change notification ----------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface BasketStore {
  getState(): BasketState;
  subscribe(listener: () => void): () => void;
  addItem(productId: string, quantity?: number): void;
  removeItem(productId: string): void;
  updateQuantity(productId: string, quantity: number): void;
  clearBasket(): void;
  prune(validIds: ReadonlySet<string>): void;
}

/**
 * `storage` is null on the server (or when the browser blocks storage); the store then simply
 * keeps the basket in memory. State is read lazily on first access, never at import time, and
 * getState() returns the same object until something changes (what React's useSyncExternalStore needs).
 */
export function createBasketStore(storage: StorageLike | null, key: string = BASKET_STORAGE_KEY): BasketStore {
  let state: BasketState | null = null;
  const listeners = new Set<() => void>();

  const load = (): BasketState => {
    try {
      return parseBasket(storage?.getItem(key) ?? null);
    } catch {
      return EMPTY_BASKET;
    }
  };
  const current = (): BasketState => (state ??= load());
  const emit = () => listeners.forEach((l) => l());
  const commit = (next: BasketState) => {
    if (next === current()) return;
    state = next;
    try {
      storage?.setItem(key, serializeBasket(next));
    } catch {
      // storage full or blocked: the basket still works for this page view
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
    addItem: (id, q = 1) => commit(addItem(current(), id, q)),
    removeItem: (id) => commit(removeItem(current(), id)),
    updateQuantity: (id, q) => commit(updateQuantity(current(), id, q)),
    clearBasket: () => commit(clearBasket(current())),
    prune: (ids) => commit(pruneUnknown(current(), ids)),
  };
}
