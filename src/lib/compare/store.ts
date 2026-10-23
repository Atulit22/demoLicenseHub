// Comparison domain and persistence. No React, no DOM requirement, no catalogue data.
// Like the wishlist, it stores nothing but catalogue slugs, capped at MAX_COMPARE. It is
// browser-local demo state, not a customer account feature.

export const COMPARE_STORAGE_KEY = "licensehub-demo-compare-v1";
export const MAX_COMPARE = 3;
const MAX_ID_LENGTH = 120;

/** Product slugs in the order they were added (this is also the column order). */
export type CompareState = readonly string[];

export const EMPTY_COMPARE: CompareState = Object.freeze([]) as CompareState;

// ---------- pure operations (each returns a new state, or the same one when nothing changed) ----------

export const isInCompare = (state: CompareState, productId: string): boolean => state.includes(productId);

export const getCompareCount = (state: CompareState): number => state.length;

export const isCompareFull = (state: CompareState): boolean => state.length >= MAX_COMPARE;

/** Never replaces an existing product: when the list is full the state is returned unchanged. */
export function addToCompare(state: CompareState, productId: string): CompareState {
  if (!productId || productId.length > MAX_ID_LENGTH || state.includes(productId) || isCompareFull(state)) return state;
  return [...state, productId];
}

export const removeFromCompare = (state: CompareState, productId: string): CompareState =>
  state.includes(productId) ? state.filter((id) => id !== productId) : state;

export const toggleCompare = (state: CompareState, productId: string): CompareState =>
  state.includes(productId) ? removeFromCompare(state, productId) : addToCompare(state, productId);

export const clearCompare = (state: CompareState): CompareState => (state.length === 0 ? state : EMPTY_COMPARE);

/** Drops references to products that no longer exist in the catalogue. */
export function pruneUnknown(state: CompareState, validIds: ReadonlySet<string>): CompareState {
  const kept = state.filter((id) => validIds.has(id));
  return kept.length === state.length ? state : kept;
}

// ---------- serialisation (storage is untrusted input) ----------

export const serializeCompare = (state: CompareState): string => JSON.stringify(state);

/** Accepts anything: corrupt JSON, wrong shapes, duplicates and more than MAX_COMPARE entries never throw. */
export function parseCompare(raw: string | null): CompareState {
  if (!raw) return EMPTY_COMPARE;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return EMPTY_COMPARE;
  }
  if (!Array.isArray(data)) return EMPTY_COMPARE;
  let state: CompareState = EMPTY_COMPARE;
  for (const entry of data) if (typeof entry === "string") state = addToCompare(state, entry);
  return state;
}

// ---------- store: persistence + change notification ----------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface CompareStore {
  getState(): CompareState;
  subscribe(listener: () => void): () => void;
  /** Returns false when the product could not be added because the list is full. */
  add(productId: string): boolean;
  remove(productId: string): void;
  clear(): void;
  prune(validIds: ReadonlySet<string>): void;
}

/**
 * `storage` is null on the server (or when the browser blocks storage); the store then keeps the
 * list in memory. State is read lazily on first access, never at import time, and getState()
 * returns the same object until something changes (what useSyncExternalStore needs).
 */
export function createCompareStore(storage: StorageLike | null, key: string = COMPARE_STORAGE_KEY): CompareStore {
  let state: CompareState | null = null;
  const listeners = new Set<() => void>();

  const load = (): CompareState => {
    try {
      return parseCompare(storage?.getItem(key) ?? null);
    } catch {
      return EMPTY_COMPARE;
    }
  };
  const current = (): CompareState => (state ??= load());
  const emit = () => listeners.forEach((l) => l());
  const commit = (next: CompareState) => {
    if (next === current()) return;
    state = next;
    try {
      storage?.setItem(key, serializeCompare(next));
    } catch {
      // storage full or blocked: the comparison still works for this page view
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
    add(id) {
      const before = current();
      if (before.includes(id)) return true;
      commit(addToCompare(before, id));
      return current() !== before;
    },
    remove: (id) => commit(removeFromCompare(current(), id)),
    clear: () => commit(clearCompare(current())),
    prune: (ids) => commit(pruneUnknown(current(), ids)),
  };
}
