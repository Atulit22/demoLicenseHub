import { createBasketStore, type StorageLike } from "./store";

/** localStorage can throw just by being touched (blocked cookies, some private modes). */
function browserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The app's single basket. On the server the storage is null, so nothing touches window or
 * localStorage during server rendering; the store reads storage lazily, on the client only.
 */
export const basketStore = createBasketStore(browserStorage());
