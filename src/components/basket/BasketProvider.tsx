"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { basketStore } from "@/lib/basket/browserStore";
import { priceBasket, priceServerCart, type BasketLine } from "@/lib/basket/pricing";
import {
  addToCart,
  cartErrorText,
  clearCartToken,
  clearServerCart,
  fetchCart,
  fetchCommerceStatus,
  getCartToken,
  openCart,
  refreshCartPrices,
  removeFromCart,
  setCartQuantity,
  setCartToken,
  type CartResult,
  type CommerceStatus,
  type PaymentMethod,
  type ServerCart,
} from "@/lib/basket/serverCart";
import { EMPTY_BASKET, getItemCount as countIn, getItemQuantity as quantityIn } from "@/lib/basket/store";
import { toBasketProduct } from "@/lib/format";
import { useProductLookup } from "@/lib/useProductLookup";
import type { BasketProduct } from "@/types/catalogue";

/**
 * React binding for the basket. It works in one of two modes, decided by the server's commerce switch:
 *
 *   ordering closed  the basket is a browser-local list of product ids (lib/basket/store), exactly as before; nothing is sent anywhere.
 *   ordering open    the basket IS the server cart (/api/cart): prices, orderability and quantities are the server's. An anonymous visitor
 *                    holds a cart token; a signed-in customer's cart follows their account, so it survives a change of device. A basket
 *                    saved in the browser before ordering opened is moved into the server cart once, then removed from the browser.
 *
 * Product names and artwork come from the catalogue lookup in both modes. Components talk to useBasket() and never to storage or fetch.
 */
export interface BasketApi {
  /** False during server rendering and hydration, and until the basket (and the products in it) have loaded. */
  ready: boolean;
  /** true = the server is taking orders; false = it is not (nothing can be added); null = not known yet. */
  commerceOpen: boolean | null;
  /** Countries orders can be placed from (empty until known and while ordering is closed). */
  countries: string[];
  /** The ways to pay the checkout offers (empty until known and while ordering is closed). */
  paymentMethods: PaymentMethod[];
  /** PayPal's public client id for its JavaScript SDK, when PayPal is offered. */
  paypal: CommerceStatus["paypal"];
  lines: BasketLine<BasketProduct>[];
  itemCount: number;
  /** Excluding VAT. VAT is worked out by the server at checkout. */
  subtotalCents: number;
  /** The last problem the server reported for a basket change, in plain language; cleared by the next successful change. */
  error: string | null;
  /** Resolves true when the change was applied. */
  addItem(productId: string, quantity?: number): Promise<boolean>;
  removeItem(productId: string): Promise<boolean>;
  updateQuantity(productId: string, quantity: number): Promise<boolean>;
  clearBasket(): Promise<boolean>;
  /** Reloads the server cart (after an order is placed, for example). */
  refreshCart(): Promise<void>;
  /** The customer saw that a price moved and accepts the current prices (server mode). */
  acceptPriceChanges(): Promise<boolean>;
  getItemQuantity(productId: string): number;
  getItemCount(): number;
  getSubtotal(): number;
  isOpen: boolean;
  openDrawer(): void;
  closeDrawer(): void;
}

const BasketContext = createContext<BasketApi | null>(null);

const noopSubscribe = () => () => {};

export function BasketProvider({ children }: { children: ReactNode }) {
  const localState = useSyncExternalStore(basketStore.subscribe, basketStore.getState, () => EMPTY_BASKET);
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const { status: authStatus, customer } = useAuth();
  const signedIn = customer !== null;
  const [isOpen, setOpen] = useState(false);
  const [commerceOpen, setCommerceOpen] = useState<boolean | null>(null);
  const [countries, setCountries] = useState<string[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [paypal, setPaypal] = useState<CommerceStatus["paypal"]>(null);
  const [cart, setCart] = useState<ServerCart | null>(null);
  const [cartLoaded, setCartLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const serverMode = commerceOpen === true;

  useEffect(() => {
    let live = true;
    void fetchCommerceStatus().then((status) => {
      if (!live) return;
      setCommerceOpen(status?.open ?? false); // unknown = closed: nothing is offered that may not work
      setCountries(status?.countries ?? []);
      setPaymentMethods(status?.paymentMethods ?? []);
      setPaypal(status?.paypal ?? null);
    });
    return () => {
      live = false;
    };
  }, []);

  // One request at a time against the cart: rapid clicks apply in order instead of racing each other.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const serial = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  /** Applies a cart answer to state. Returns whether the change succeeded. */
  const apply = useCallback((res: CartResult): boolean => {
    if (res.ok) {
      setCart(res.cart);
      setError(null);
      return true;
    }
    setError(cartErrorText(res.code, res.status));
    return false;
  }, []);

  /** Makes sure a cart exists for this caller; an anonymous caller's new token is stored. */
  const ensureCart = useCallback(async (): Promise<boolean> => {
    // A signed-in customer may have no open cart (their last one was turned into an order): opening is get-or-create, so always do it.
    // An anonymous visitor who already holds a token has a cart; one without a token needs one.
    if (!signedIn && getCartToken()) return true;
    const res = await openCart();
    if (signedIn) return res.ok ? (setCart(res.cart), true) : apply(res);
    if (!res.ok || !res.token) return apply(res.ok ? { ok: false, status: 0, code: "unexpected_response" } : res);
    setCartToken(res.token);
    return true;
  }, [signedIn, apply]);

  const load = useCallback(async () => {
    if (!signedIn && !getCartToken()) {
      setCart(null);
      return;
    }
    const res = await fetchCart();
    if (res.ok) setCart(res.cart);
    else if (res.status === 404) {
      setCart(null);
      if (!signedIn) clearCartToken(); // the token's cart is gone (expired or converted): start fresh next time
    }
    // any other failure keeps what is on screen; the next change or reload retries
  }, [signedIn]);

  // Load the server cart when ordering is open and we know who is browsing; move a saved browser basket in once.
  const migrated = useRef(false);
  useEffect(() => {
    if (!serverMode || authStatus !== "ready") return;
    let live = true;
    void serial(async () => {
      await load();
      const saved = basketStore.getState().items;
      if (saved.length > 0 && !migrated.current) {
        migrated.current = true;
        if (await ensureCart()) {
          let last: CartResult | null = null;
          for (const item of saved) last = await addToCart(item.productId, item.quantity); // a line the server refuses is simply not carried over
          if (last?.ok) setCart(last.cart);
          else await load();
        }
        basketStore.clearBasket();
      }
      if (live) setCartLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [serverMode, authStatus, signedIn, load, ensureCart, serial]);

  const ids = useMemo(() => (serverMode ? (cart?.lines ?? []).map((l) => l.productId) : localState.items.map((i) => i.productId)), [serverMode, cart, localState]);
  const { products, settled } = useProductLookup(ids);
  // Local mode only: a saved line for something that cannot be ordered is dropped like an unknown id, never totalled at 0.
  // Server mode keeps every product the catalogue knows (the server decides what is orderable and prices it).
  const catalogue = useMemo(() => new Map<string, BasketProduct>(products.map(toBasketProduct).filter((p) => serverMode || p.purchasable).map((p) => [p.id, p])), [products, serverMode]);

  // Forget locally saved products the server says no longer exist. Only after a complete answer: a failed or pending lookup must never empty the basket.
  useEffect(() => {
    if (!serverMode && commerceOpen !== null && settled && ids.length > 0) basketStore.prune(new Set(catalogue.keys()));
  }, [serverMode, commerceOpen, settled, ids, catalogue]);

  const priced = useMemo(() => (serverMode ? priceServerCart(cart?.lines ?? [], catalogue) : priceBasket(localState, catalogue)), [serverMode, cart, localState, catalogue]);
  const openDrawer = useCallback(() => setOpen(true), []);
  const closeDrawer = useCallback(() => setOpen(false), []);

  const addItem = useCallback(
    (productId: string, quantity = 1) => {
      if (commerceOpen === null) return Promise.resolve(false);
      if (!serverMode) {
        basketStore.addItem(productId, quantity);
        return Promise.resolve(true);
      }
      return serial(async () => (await ensureCart()) && apply(await addToCart(productId, quantity)));
    },
    [commerceOpen, serverMode, serial, ensureCart, apply],
  );
  const removeItem = useCallback(
    (productId: string) => {
      if (!serverMode) {
        basketStore.removeItem(productId);
        return Promise.resolve(true);
      }
      return serial(async () => apply(await removeFromCart(productId)));
    },
    [serverMode, serial, apply],
  );
  const updateQuantity = useCallback(
    (productId: string, quantity: number) => {
      if (!serverMode) {
        basketStore.updateQuantity(productId, quantity);
        return Promise.resolve(true);
      }
      return serial(async () => apply(await setCartQuantity(productId, Math.max(0, Math.min(99, Math.trunc(quantity))))));
    },
    [serverMode, serial, apply],
  );
  const clearBasket = useCallback(() => {
    if (!serverMode) {
      basketStore.clearBasket();
      return Promise.resolve(true);
    }
    return serial(async () => apply(await clearServerCart()));
  }, [serverMode, serial, apply]);
  const refreshCart = useCallback(() => serial(load), [serial, load]);
  const acceptPriceChanges = useCallback(() => (serverMode ? serial(async () => apply(await refreshCartPrices())) : Promise.resolve(true)), [serverMode, serial, apply]);

  const localReady = commerceOpen === false && settled;
  const ready = hydrated && (serverMode ? cartLoaded && settled : localReady);
  const serverCount = (cart?.lines ?? []).reduce((s, l) => s + l.quantity, 0);

  const api = useMemo<BasketApi>(
    () => ({
      ready,
      commerceOpen,
      countries,
      paymentMethods,
      paypal,
      lines: priced.lines,
      // Until the lookup finishes, count the stored units so the header badge does not flicker to 0.
      itemCount: settled ? priced.itemCount : serverMode ? serverCount : countIn(localState),
      subtotalCents: priced.subtotalCents,
      error,
      addItem,
      removeItem,
      updateQuantity,
      clearBasket,
      refreshCart,
      acceptPriceChanges,
      getItemQuantity: (id) => (serverMode ? (cart?.lines.find((l) => l.productId === id)?.quantity ?? 0) : quantityIn(localState, id)),
      getItemCount: () => (settled ? priced.itemCount : serverMode ? serverCount : countIn(localState)),
      getSubtotal: () => priced.subtotalCents,
      isOpen,
      openDrawer,
      closeDrawer,
    }),
    [ready, commerceOpen, countries, paymentMethods, paypal, settled, priced, serverMode, serverCount, localState, cart, error, addItem, removeItem, updateQuantity, clearBasket, refreshCart, acceptPriceChanges, isOpen, openDrawer, closeDrawer],
  );

  return <BasketContext.Provider value={api}>{children}</BasketContext.Provider>;
}

export function useBasket(): BasketApi {
  const ctx = useContext(BasketContext);
  if (!ctx) throw new Error("useBasket must be used inside <BasketProvider>");
  return ctx;
}
