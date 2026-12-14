// The ONE currency the storefront sells and displays in. Prices of other currencies may be stored (VariantPrice has one row per
// currency, e.g. AED and USD from the Tresbizz price list) but a cart, an order and a payment are always in this currency, so two
// currencies are never mixed. NEXT_PUBLIC_ so the same value is inlined into server and browser bundles at build time.
// Unset = EUR (the historical default the existing tests assume). Production sets it in netlify.toml [build.environment].

const SUPPORTED = ["AED", "USD", "EUR"] as const;
export type StoreCurrency = (typeof SUPPORTED)[number];

function resolve(raw: string | undefined): StoreCurrency {
  const v = (raw ?? "").trim().toUpperCase();
  if (v === "") return "EUR";
  if ((SUPPORTED as readonly string[]).includes(v)) return v as StoreCurrency;
  throw new Error(`NEXT_PUBLIC_STORE_CURRENCY must be one of ${SUPPORTED.join(", ")} (got "${raw}")`);
}

export const STORE_CURRENCY: StoreCurrency = resolve(process.env.NEXT_PUBLIC_STORE_CURRENCY);

/** Intl locale used to print the store currency (en-AE prints "AED 175.00"; en-IE prints "€49.00"). */
export const STORE_LOCALE = STORE_CURRENCY === "AED" ? "en-AE" : STORE_CURRENCY === "USD" ? "en-US" : "en-IE";
