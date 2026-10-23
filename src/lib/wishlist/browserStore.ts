import { createWishlistStore, type StorageLike } from "./store";

/** localStorage can throw just by being touched (blocked cookies, some private modes). */
function browserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The app's single wishlist. Storage is null on the server, so nothing touches window during SSR. */
export const wishlistStore = createWishlistStore(browserStorage());
