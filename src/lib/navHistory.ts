// Remembers the previous in-app URL for the current browser tab, so a product page can tell whether
// the visitor arrived from the catalogue. Stored in sessionStorage (per tab, cleared with the tab).
// It is only a hint for the Back button; the catalogue's real state still lives in its URL.

const KEY = "lh:nav";

export interface NavMemory {
  prev: string | null;
  current: string | null;
}

export function readNav(): NavMemory {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as NavMemory;
  } catch {
    // storage unavailable (private mode, blocked): behave as if there is no history
  }
  return { prev: null, current: null };
}

/** Called on every route or query change. Reloading the same URL does not overwrite `prev`. */
export function recordNav(url: string) {
  try {
    const { current } = readNav();
    if (current === url) return;
    sessionStorage.setItem(KEY, JSON.stringify({ prev: current, current: url } satisfies NavMemory));
  } catch {
    // ignore
  }
}

/**
 * The URL the visitor was on before `now`. Works whether or not recordNav() has already run for `now`
 * (after it, `current` is `now` and the answer is `prev`; before it, the answer is `current`).
 */
export function previousUrl(now: string): string | null {
  const { prev, current } = readNav();
  return current === now ? prev : current;
}

export const isCatalogueUrl = (url: string | null): url is string => url === "/products" || (url?.startsWith("/products?") ?? false);
