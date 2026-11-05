// Server-side cart rules. Pure functions over plain data; persistence (Cart / CartItem tables) sits behind
// them. The browser basket (src/lib/basket) keeps working on its own and is not connected to this yet.
//
// Prices come only from the server's variant record (`orderability`). No function here accepts a price
// from a caller, so a client cannot choose what it pays. Each item stores a price snapshot; checkout
// compares it with the current price and asks the customer to confirm if it moved.

import type { Currency } from "./money";
import { orderability, type CommerceVariant, type NotOrderableReason } from "./variant";

export const MAX_LINE_QUANTITY = 99;

export interface CartItem {
  variantId: string;
  quantity: number;
  unitPriceCents: number;
  currency: Currency;
  priceBasis: "licensehub";
  priceSnapshotAt: Date;
}

export interface Cart {
  id: string;
  /** Fixed by the first item; a cart holds one currency. */
  currency: Currency | null;
  items: readonly CartItem[];
}

export type CartErrorCode = "variant_not_found" | "not_orderable" | "currency_mismatch" | "invalid_quantity" | "not_in_cart";
export type CartResult = { ok: true; cart: Cart } | { ok: false; code: CartErrorCode; reason?: NotOrderableReason };

export const emptyCart = (id: string): Cart => ({ id, currency: null, items: [] });
const fail = (code: CartErrorCode, reason?: NotOrderableReason): CartResult => ({ ok: false, code, reason });
const validQty = (q: unknown): q is number => typeof q === "number" && Number.isInteger(q) && q >= 1 && q <= MAX_LINE_QUANTITY;

export function addItem(cart: Cart, variant: CommerceVariant | null, quantity: number, commerceEnabled: boolean, now: Date): CartResult {
  if (!validQty(quantity)) return fail("invalid_quantity");
  if (!variant) return fail("variant_not_found");
  const o = orderability(variant, commerceEnabled);
  if (!o.orderable) return fail("not_orderable", o.reason);
  if (cart.currency !== null && cart.currency !== o.currency) return fail("currency_mismatch");

  const existing = cart.items.find((i) => i.variantId === variant.id);
  const total = (existing?.quantity ?? 0) + quantity;
  if (total > MAX_LINE_QUANTITY) return fail("invalid_quantity");
  // Re-adding refreshes the snapshot for the whole line: one line, one price.
  const item: CartItem = { variantId: variant.id, quantity: total, unitPriceCents: o.unitPriceCents, currency: o.currency, priceBasis: "licensehub", priceSnapshotAt: now };
  const items = existing ? cart.items.map((i) => (i.variantId === variant.id ? item : i)) : [...cart.items, item];
  return { ok: true, cart: { ...cart, currency: o.currency, items } };
}

export function setQuantity(cart: Cart, variantId: string, quantity: number): CartResult {
  if (!cart.items.some((i) => i.variantId === variantId)) return fail("not_in_cart");
  if (quantity === 0) return removeItem(cart, variantId);
  if (!validQty(quantity)) return fail("invalid_quantity");
  return { ok: true, cart: { ...cart, items: cart.items.map((i) => (i.variantId === variantId ? { ...i, quantity } : i)) } };
}

export const clearCart = (cart: Cart): Cart => ({ ...cart, currency: null, items: [] });

export function removeItem(cart: Cart, variantId: string): CartResult {
  if (!cart.items.some((i) => i.variantId === variantId)) return fail("not_in_cart");
  const items = cart.items.filter((i) => i.variantId !== variantId);
  return { ok: true, cart: { ...cart, currency: items.length ? cart.currency : null, items } };
}

export type LineCheck =
  | { variantId: string; status: "ok" }
  | { variantId: string; status: "price_changed"; snapshotCents: number; currentCents: number }
  | { variantId: string; status: "not_orderable"; reason: NotOrderableReason | "variant_not_found" };

/** Compares each snapshot with what the server would charge now. Used before checkout; changes nothing. */
export function checkCart(cart: Cart, lookup: (id: string) => CommerceVariant | null, commerceEnabled: boolean): LineCheck[] {
  return cart.items.map((item): LineCheck => {
    const variant = lookup(item.variantId);
    if (!variant) return { variantId: item.variantId, status: "not_orderable", reason: "variant_not_found" };
    const o = orderability(variant, commerceEnabled);
    if (!o.orderable) return { variantId: item.variantId, status: "not_orderable", reason: o.reason };
    if (o.unitPriceCents !== item.unitPriceCents || o.currency !== item.currency) return { variantId: item.variantId, status: "price_changed", snapshotCents: item.unitPriceCents, currentCents: o.unitPriceCents };
    return { variantId: item.variantId, status: "ok" };
  });
}

/**
 * The customer has seen that a price moved and accepted the current one: every line that can still be ordered takes the server's price
 * and currency NOW (a new snapshot). A line that can no longer be ordered is left exactly as it is (checkout will say so); this never
 * removes anything and never accepts a price from the caller.
 */
export function refreshPrices(cart: Cart, lookup: (id: string) => CommerceVariant | null, commerceEnabled: boolean, now: Date): Cart {
  const sameCurrency = (c: Currency) => cart.items.every((i) => i.currency === c) || cart.items.length === 1;
  const items = cart.items.map((item): CartItem => {
    const variant = lookup(item.variantId);
    if (!variant) return item;
    const o = orderability(variant, commerceEnabled);
    if (!o.orderable || !sameCurrency(o.currency) || (o.unitPriceCents === item.unitPriceCents && o.currency === item.currency)) return item;
    return { ...item, unitPriceCents: o.unitPriceCents, currency: o.currency, priceSnapshotAt: now };
  });
  const currency = items.length ? (items.every((i) => i.currency === items[0].currency) ? items[0].currency : cart.currency) : cart.currency;
  return { ...cart, currency, items };
}

/** Net sum of the snapshot prices. Informational: an order is always priced from the server's current prices. */
export const cartSubtotal = (cart: Cart): number => cart.items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0);
