// Browser client for the server-side cart (/api/cart). No React. The server owns prices and rules: this file only sends product ids and
// quantities and returns what the server says. An anonymous visitor's cart is addressed by a random token the server hands out ONCE;
// it is kept in localStorage (never in a cookie, so it is not sent by default) and sent as `x-cart-token`. A signed-in customer's cart is
// addressed by their session cookie and the token is ignored (and dropped after sign-in, when the server merges the two carts).

export const CART_TOKEN_KEY = "licensehub-cart-token-v1";

/** Same shape the server uses for the token (src/server/services/handlers.ts). */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,200}$/;

export interface ServerCartLine {
  /** The public product id (the catalogue slug). */
  productId: string;
  quantity: number;
  /** The server's current selling price, excluding VAT. */
  unitPriceCents: number;
  currency: string;
}

export interface ServerCart {
  id: string;
  currency: string;
  lines: ServerCartLine[];
}

export type CartResult = { ok: true; cart: ServerCart | null; token?: string } | { ok: false; status: number; code: string; reason?: string };

// ---------- token storage (localStorage can throw just by being touched) ----------

export function getCartToken(): string | null {
  try {
    const t = window.localStorage.getItem(CART_TOKEN_KEY);
    return t && TOKEN_SHAPE.test(t) ? t : null;
  } catch {
    return null;
  }
}
export function setCartToken(token: string): void {
  try {
    window.localStorage.setItem(CART_TOKEN_KEY, token);
  } catch {
    // blocked storage: the cart works for this page view only
  }
}
export function clearCartToken(): void {
  try {
    window.localStorage.removeItem(CART_TOKEN_KEY);
  } catch {
    // nothing to clear
  }
}

// ---------- API calls ----------

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<CartResult> {
  const token = getCartToken();
  try {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: { ...(method !== "GET" && method !== "DELETE" ? { "content-type": "application/json" } : {}), ...(token ? { "x-cart-token": token } : {}) },
      body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}),
    });
    const json = (await res.json().catch(() => null)) as { cart?: unknown; token?: string; error?: { code?: string; details?: string[] } } | null;
    if (res.ok) return { ok: true, cart: parseCart(json?.cart), ...(typeof json?.token === "string" ? { token: json.token } : {}) };
    return { ok: false, status: res.status, code: json?.error?.code ?? "unexpected_response", reason: json?.error?.details?.[0] };
  } catch {
    return { ok: false, status: 0, code: "network_error" };
  }
}

/** The server is trusted, but a malformed answer must not crash the page: anything unexpected is "no cart". */
export function parseCart(raw: unknown): ServerCart | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as { id?: unknown; currency?: unknown; lines?: unknown };
  if (typeof c.id !== "string" || typeof c.currency !== "string" || !Array.isArray(c.lines)) return null;
  const lines: ServerCartLine[] = [];
  for (const l of c.lines) {
    const x = l as Partial<ServerCartLine> | null;
    if (x && typeof x.productId === "string" && Number.isInteger(x.quantity) && Number.isInteger(x.unitPriceCents)) lines.push({ productId: x.productId, quantity: x.quantity as number, unitPriceCents: x.unitPriceCents as number, currency: typeof x.currency === "string" ? x.currency : c.currency });
  }
  return { id: c.id, currency: c.currency, lines };
}

export const fetchCart = () => call("GET", "/api/cart");
/** Opens (or returns) the caller's cart. For an anonymous caller the response carries the new token once. */
export const openCart = () => call("POST", "/api/cart", {});
export const addToCart = (productId: string, quantity: number) => call("POST", "/api/cart/items", { variantId: productId, quantity });
export const setCartQuantity = (productId: string, quantity: number) => call("PATCH", `/api/cart/items/${encodeURIComponent(productId)}`, { quantity });
export const removeFromCart = (productId: string) => call("DELETE", `/api/cart/items/${encodeURIComponent(productId)}`);
/** The customer accepted the current prices after a price moved. */
export const refreshCartPrices = () => call("POST", "/api/cart/refresh", {});
export const clearServerCart = () => call("DELETE", "/api/cart");

/** A way to pay the checkout offers (the server decides which; Stripe = "Card", PayPal = "PayPal"). */
export interface PaymentMethod {
  key: string;
  label: string;
}

export interface CommerceStatus {
  open: boolean;
  /** Two-letter codes of the countries orders can be placed from (those the tax rules cover). Empty while closed. */
  countries: string[];
  /** In the order the checkout shows them; the first is preselected. Empty while closed. */
  paymentMethods: PaymentMethod[];
  /** PayPal's PUBLIC client id for its JavaScript SDK, when PayPal is offered. */
  paypal: { clientId: string; environment: string } | null;
}

/** Whether ordering is open and where. null = could not be determined (treated as closed by callers: nothing is offered that may not work). */
export async function fetchCommerceStatus(): Promise<CommerceStatus | null> {
  try {
    const res = await fetch("/api/commerce/status", { cache: "no-store" });
    if (!res.ok) return null;
    const json = (await res.json()) as { open?: unknown; countries?: unknown; paymentMethods?: unknown; paypal?: { clientId?: unknown; environment?: unknown } };
    if (typeof json.open !== "boolean") return null;
    const methods = Array.isArray(json.paymentMethods) ? json.paymentMethods.filter((m): m is PaymentMethod => !!m && typeof (m as PaymentMethod).key === "string" && /^[a-z]{2,20}$/.test((m as PaymentMethod).key) && typeof (m as PaymentMethod).label === "string") : [];
    const paypal = json.paypal && typeof json.paypal.clientId === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(json.paypal.clientId) ? { clientId: json.paypal.clientId, environment: json.paypal.environment === "live" ? "live" : "sandbox" } : null;
    return { open: json.open, countries: Array.isArray(json.countries) ? json.countries.filter((c): c is string => typeof c === "string" && /^[A-Z]{2}$/.test(c)) : [], paymentMethods: methods, paypal };
  } catch {
    return null;
  }
}

/** Plain-language text for a cart error code. Server codes are stable; unknown ones get a safe default. */
export function cartErrorText(code: string, status = 0): string {
  switch (code) {
    case "not_orderable":
      return "This product can't be ordered right now.";
    case "variant_not_found":
      return "This product is no longer available.";
    case "commerce_disabled":
      return "Ordering is not open yet.";
    case "invalid_quantity":
      return "That quantity isn't allowed.";
    case "currency_mismatch":
      return "Your basket is in a different currency. Check out or empty it first.";
    case "insufficient_stock":
      return "There aren't enough licences left for that.";
    case "network_error":
      return "Could not reach the server. Check your connection and try again.";
    case "rate_limited":
      return "Too many requests. Please wait a moment and try again.";
    default:
      return status >= 500 ? "Something went wrong on our side. Try again in a moment." : "That didn't work. Please try again.";
  }
}
