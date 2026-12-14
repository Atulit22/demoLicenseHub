"use client";

import { STORE_CURRENCY } from "@/lib/currency";
import { site } from "@/lib/site";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { Field, Notice } from "@/components/auth/fields";
import { ProductVisual } from "@/components/catalogue/ProductVisual";
import { Button, ButtonLink } from "@/components/ui/Button";
import { api, type SavedAddress } from "@/lib/auth/client";
import { capturePayment, checkoutErrorText, newIdempotencyKey, paymentKeyFor, paymentKeyForMethod, placeOrder, quoteCart, restoreBasket, startPayment, type BillingAddress, type Quote } from "@/lib/checkout/checkout";
import { LEGAL } from "@/lib/legal";
import { formatPrice } from "@/lib/format";
import { useBasket } from "./BasketProvider";
import { PayPalButtons } from "./PayPalButtons";

const selectClass = "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary/40";

const countryName = (code: string): string => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

const EMPTY: BillingAddress = { name: "", company: null, line1: "", line2: null, city: "", region: null, postalCode: null, countryCode: "", vatId: null };

/**
 * The checkout: sign in, billing address, tax preview, consent, place the order, pay. The server owns every figure; the totals shown
 * here come from POST /api/cart/quote, and the order recomputes them when it is placed. Placing an order is idempotent: one key per
 * visit, a disabled button while it runs, and a server that returns the same order for the same key.
 */
export function CheckoutFlow() {
  const { ready, commerceOpen, countries, paymentMethods, paypal, lines, itemCount, error: basketError, refreshCart, acceptPriceChanges, openDrawer } = useBasket();
  const { status: authStatus, customer } = useAuth();
  const router = useRouter();
  const search = useSearchParams();
  const cancelledOrder = search.get("cancelled");

  const [address, setAddress] = useState<BillingAddress>(EMPTY);
  const [saved, setSaved] = useState<SavedAddress[]>([]);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  // A price moved since the customer added the item: they must accept the current price before they can pay.
  const [priceChanged, setPriceChanged] = useState(false);
  const [terms, setTerms] = useState(false);
  const [withdrawal, setWithdrawal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [restored, setRestored] = useState<"working" | "done" | "none" | null>(cancelledOrder ? "working" : null);
  // Discount code: what the customer typed, the code the server accepted (sent with every quote and the order), and why one was refused.
  const [customerNote, setCustomerNote] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<string | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);
  // Payment method: the server lists what is offered (Stripe "Card", "PayPal"); the first is preselected.
  const [methodChoice, setMethodChoice] = useState<string | null>(null);
  const method = methodChoice && paymentMethods.some((m) => m.key === methodChoice) ? methodChoice : (paymentMethods[0]?.key ?? null);
  /** PayPal's SDK could not load: PayPal is still offered, through PayPal's own page (redirect). */
  const [paypalFallback, setPaypalFallback] = useState(false);
  const [paypalNotice, setPaypalNotice] = useState<string | null>(null);
  /** The order PayPal's window is open for (created on our server by the button's createOrder). */
  const paypalOrder = useRef<string | null>(null);
  const orderKey = useRef<string>("");
  // Synchronous re-entry guard: state updates are batched, so three quick clicks would otherwise all pass the `busy` check.
  const submitting = useRef(false);
  orderKey.current ||= typeof window === "undefined" ? "" : newIdempotencyKey();

  // The customer came back from the payment page without paying: their basket is put back (once).
  const restoreStarted = useRef(false);
  useEffect(() => {
    if (!cancelledOrder || authStatus !== "ready" || !customer || commerceOpen !== true || restoreStarted.current) return;
    restoreStarted.current = true;
    void restoreBasket(cancelledOrder).then(async (res) => {
      await refreshCart();
      setRestored(res.ok && res.data.restored > 0 ? "done" : "none");
    });
  }, [cancelledOrder, authStatus, customer, commerceOpen, refreshCart]);

  // Saved billing addresses (prefill the form with the default one).
  useEffect(() => {
    if (!customer) return;
    let live = true;
    void api<{ addresses: SavedAddress[] }>("/api/customer/addresses").then((res) => {
      if (!live || !res.ok) return;
      const billing = res.data.addresses.filter((a) => a.kind === "billing");
      setSaved(billing);
      const pick = billing.find((a) => a.isDefault) ?? billing[0];
      if (pick) setAddress((cur) => (cur.line1 ? cur : toBilling(pick)));
      else setAddress((cur) => (cur.name ? cur : { ...cur, name: customer.name ?? "" }));
    });
    return () => {
      live = false;
    };
  }, [customer]);

  // Tax preview whenever the billing country (or the basket) changes.
  const cartKey = useMemo(() => lines.map((l) => `${l.product.id}:${l.quantity}:${l.product.priceCents}`).join("|"), [lines]);
  const country = address.countryCode;
  useEffect(() => {
    if (!customer || commerceOpen !== true || lines.length === 0 || !country) return;
    let live = true;
    void quoteCart(country, coupon).then((res) => {
      if (!live) return;
      if (res.ok) {
        setQuote(res.data.quote);
        setQuoteError(null);
        setPriceChanged(false);
      } else if (res.error.code === "coupon_invalid") {
        // The code no longer applies (basket changed, limit reached, expired): drop it and price without it.
        setCouponError(checkoutErrorText(res.error.code, res.status, res.error.message));
        setCoupon(null);
      } else {
        setQuote(null);
        setPriceChanged(res.error.code === "price_changed");
        setQuoteError(checkoutErrorText(res.error.code, res.status, res.error.details?.[0]));
      }
    });
    return () => {
      live = false;
    };
    // cartKey stands in for `lines`: the quote is re-fetched when what is in the basket changes, not on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer, commerceOpen, country, cartKey, coupon]);

  const applyCoupon = useCallback(async () => {
    const code = couponInput.trim();
    if (!code) return;
    if (!country) {
      setCouponError("Choose your billing country first, so the total can be calculated.");
      return;
    }
    setCouponBusy(true);
    setCouponError(null);
    const res = await quoteCart(country, code);
    setCouponBusy(false);
    if (res.ok) {
      setCoupon(res.data.quote.couponCode);
      setQuote(res.data.quote);
      setQuoteError(null);
    } else {
      setCouponError(checkoutErrorText(res.error.code, res.status, res.error.message));
    }
  }, [couponInput, country]);
  const removeCoupon = () => {
    setCoupon(null);
    setCouponInput("");
    setCouponError(null);
  };

  const set = (k: keyof BillingAddress) => (e: { target: { value: string } }) => setAddress((a) => ({ ...a, [k]: k === "company" || k === "line2" || k === "region" || k === "postalCode" || k === "vatId" ? e.target.value || null : e.target.value }));

  const verified = Boolean(customer?.emailVerified);
  const [resent, setResent] = useState<"idle" | "sending" | "sent">("idle");
  const resend = useCallback(async () => {
    setResent("sending");
    await api("/api/auth/resend-verification", { method: "POST", body: {} });
    setResent("sent");
  }, []);

  const phoneDigits = customerPhone.replace(/\D/g, "").length;
  const phoneOk = /^\+?[0-9 ()\-.]+$/.test(customerPhone.trim()) && phoneDigits >= 6 && phoneDigits <= 20;
  const canPlace = verified && Boolean(quote) && terms && withdrawal && !busy && !redirecting && address.name.trim() !== "" && address.line1.trim() !== "" && address.city.trim() !== "" && Boolean(country) && phoneOk;

  const submit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!canPlace || submitting.current) return;
      submitting.current = true;
      setBusy(true);
      setErrors([]);
      const order = await placeOrder({ ...address, vatId: null }, orderKey.current, coupon, customerNote, customerPhone);
      if (!order.ok) {
        submitting.current = false;
        setBusy(false);
        if (order.error.code === "coupon_invalid") {
          // Nothing was created. Drop the code; the quote refreshes without it and the customer sees the new total before trying again.
          setCoupon(null);
          setCouponError(checkoutErrorText(order.error.code, order.status, order.error.message));
          setErrors(["Your discount code could no longer be applied. Check the updated total and place the order again."]);
          return;
        }
        setErrors([checkoutErrorText(order.error.code, order.status, order.error.details?.[0])]);
        if (order.error.code === "price_changed") {
          setQuote(null);
          setPriceChanged(true); // the customer must accept the new price (button below) before they can place the order
        } else if (order.error.code === "insufficient_stock" || order.error.code === "not_orderable") await refreshCart();
        return;
      }
      const pay = await startPayment(order.data.order.id, method && method !== "stripe" && method !== "fake" ? paymentKeyForMethod(orderKey.current, method) : paymentKeyFor(orderKey.current), method ?? undefined);
      if (!pay.ok) {
        submitting.current = false;
        setBusy(false);
        setErrors([checkoutErrorText(pay.error.code, pay.status, pay.error.message)]);
        return;
      }
      setRedirecting(true); // keep the page from showing an "empty basket" while the browser leaves
      window.location.assign(pay.data.redirectUrl ?? `/checkout/return?order=${encodeURIComponent(order.data.order.id)}`);
    },
    [address, canPlace, refreshCart, coupon, method, customerNote, customerPhone],
  );

  // ---------- PayPal (JavaScript SDK buttons) ----------

  /** After PayPal was closed or failed: the order's items go back in the basket and the next attempt is a new order (new key). */
  const abandonPaypalOrder = useCallback(async () => {
    const id = paypalOrder.current;
    paypalOrder.current = null;
    orderKey.current = newIdempotencyKey();
    submitting.current = false;
    setBusy(false);
    if (id) await restoreBasket(id);
    await refreshCart();
  }, [refreshCart]);

  const paypalCanStart = useCallback(() => {
    setPaypalNotice(null);
    if (canPlace && !submitting.current) {
      setErrors([]);
      return true;
    }
    if (!submitting.current) setErrors([!verified ? "Verify your email address to place an order." : "Complete your billing details and tick both boxes above before paying."]);
    return false;
  }, [canPlace, verified]);

  const paypalCreateOrder = useCallback(async (): Promise<string> => {
    submitting.current = true;
    setBusy(true);
    const order = await placeOrder({ ...address, vatId: null }, orderKey.current, coupon, customerNote, customerPhone);
    if (!order.ok) {
      submitting.current = false;
      setBusy(false);
      if (order.error.code === "coupon_invalid") setCoupon(null);
      if (order.error.code === "price_changed") {
        setQuote(null);
        setPriceChanged(true);
      } else if (order.error.code === "insufficient_stock" || order.error.code === "not_orderable") await refreshCart();
      throw new Error(checkoutErrorText(order.error.code, order.status, order.error.message ?? order.error.details?.[0]));
    }
    paypalOrder.current = order.data.order.id;
    const pay = await startPayment(order.data.order.id, paymentKeyForMethod(orderKey.current, "paypal"), "paypal");
    const ref = pay.ok ? pay.data.payment.providerReference : null;
    if (!pay.ok || !ref) {
      await abandonPaypalOrder();
      throw new Error(pay.ok ? "PayPal could not be opened. Nothing was charged. Please try again." : checkoutErrorText(pay.error.code, pay.status, pay.error.message));
    }
    return ref;
  }, [address, coupon, refreshCart, abandonPaypalOrder, customerNote, customerPhone]);

  const paypalApprove = useCallback(async (): Promise<"done" | "restart"> => {
    const id = paypalOrder.current;
    if (!id) return "done";
    // OUR server captures at PayPal and applies PayPal's answer; the return page then shows the order's real state.
    const res = await capturePayment(id);
    if (!res.ok && res.error.code === "payment_declined") {
      setErrors([checkoutErrorText(res.error.code, res.status, res.error.message)]);
      return "restart"; // PayPal lets the customer pick another funding source in the same window
    }
    if (!res.ok && res.error.code === "payment_not_capturable") {
      setErrors([checkoutErrorText(res.error.code, res.status, res.error.message)]);
      await abandonPaypalOrder();
      return "done";
    }
    // Captured, or an unknown outcome (the return page waits for PayPal's confirmation either way).
    setRedirecting(true);
    router.push(`/checkout/return?order=${encodeURIComponent(id)}`);
    return "done";
  }, [abandonPaypalOrder, router]);

  const paypalCancel = useCallback(() => {
    setPaypalNotice("PayPal was closed before paying. Nothing was charged.");
    void abandonPaypalOrder();
  }, [abandonPaypalOrder]);

  const paypalError = useCallback(
    (message: string) => {
      setErrors([message]);
      if (paypalOrder.current) void abandonPaypalOrder();
      else {
        submitting.current = false;
        setBusy(false);
      }
    },
    [abandonPaypalOrder],
  );
  const usePaypalButtons = method === "paypal" && paypal !== null && !paypalFallback && quote !== null;

  // ---------- states before the form ----------

  if (commerceOpen === false) {
    return (
      <div className="rounded-store border border-line bg-surface px-6 py-10 text-center">
        <p className="font-medium">Online ordering is not open yet</p>
        <p className="mt-1 text-sm text-fg-muted">Nothing can be ordered or charged right now.</p>
        <ButtonLink href="/products" className="mt-5">Browse software</ButtonLink>
      </div>
    );
  }
  if (!ready || authStatus !== "ready" || restored === "working") return <div className="h-64 rounded-store bg-surface-muted" aria-hidden />;
  if (redirecting) return <p role="status" className="rounded-store border border-line bg-surface px-6 py-10 text-center font-medium">Taking you to the payment page…</p>;

  const cancelNotice =
    cancelledOrder && restored ? (
      <Notice kind="info">{restored === "done" ? "Payment was cancelled and nothing was charged. Your basket is back as you left it." : "Payment was cancelled and nothing was charged."}</Notice>
    ) : null;

  if (lines.length === 0) {
    return (
      <div className="space-y-4">
        {cancelNotice}
        <div className="rounded-store border border-dashed border-line-strong bg-surface px-6 py-12 text-center">
          <p className="font-medium">Your basket is empty</p>
          <p className="mt-1 text-sm text-fg-muted">Add software licences from the catalogue to check out.</p>
          <ButtonLink href="/products" className="mt-5">Browse software</ButtonLink>
        </div>
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="space-y-4">
        {cancelNotice}
        <Summary lines={lines} itemCount={itemCount} onEdit={openDrawer} quote={null} />
        <section aria-labelledby="signin-gate" className="rounded-store border border-line bg-surface px-5 py-6">
          <h2 id="signin-gate" className="text-lg font-semibold tracking-tight">Sign in to check out</h2>
          <p className="mt-1 text-sm text-fg-muted">Your licence keys are delivered to your account, so you need one to order. Your basket comes with you.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <ButtonLink href="/login?next=/checkout">Sign in</ButtonLink>
            <ButtonLink href="/register?next=/checkout" variant="outline">Create an account</ButtonLink>
          </div>
        </section>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate={false}>
      {cancelNotice}
      {basketError && <Notice kind="error">{basketError}</Notice>}
      <Summary lines={lines} itemCount={itemCount} onEdit={openDrawer} quote={quote} />

      <section aria-labelledby="discount-code" className="rounded-store border border-line bg-surface px-5 py-4">
        <h2 id="discount-code" className="text-sm font-semibold">Discount code</h2>
        {coupon ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm">
            <p role="status"><span className="font-mono font-semibold">{coupon}</span> applied{quote && quote.discountCents > 0 ? <> · you save <span className="font-mono tabular-nums">{formatPrice(quote.discountCents)}</span></> : null}</p>
            <button type="button" onClick={removeCoupon} className="text-sm text-fg-muted underline hover:text-fg">Remove</button>
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="coupon" className="sr-only">Discount code</label>
              <input id="coupon" value={couponInput} onChange={(e) => setCouponInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void applyCoupon(); } }} maxLength={40} autoComplete="off" spellCheck={false} placeholder="Enter a code" aria-invalid={couponError ? true : undefined} aria-describedby={couponError ? "coupon-error" : undefined} className="h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 font-mono text-sm uppercase text-fg placeholder:font-sans placeholder:normal-case focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary/40" />
            </div>
            <Button type="button" variant="outline" onClick={() => void applyCoupon()} disabled={couponBusy || !couponInput.trim()}>{couponBusy ? "Checking…" : "Apply"}</Button>
          </div>
        )}
        {couponError && <p id="coupon-error" role="alert" className="mt-2 text-sm text-danger">{couponError}</p>}
      </section>

      <section aria-labelledby="billing" className="rounded-store border border-line bg-surface px-5 py-5">
        <h2 id="billing" className="text-lg font-semibold tracking-tight">Billing details</h2>
        {saved.length > 1 && (
          <div className="mt-3">
            <label htmlFor="saved-address" className="mb-1 block text-sm font-medium">Saved addresses</label>
            <select id="saved-address" className={selectClass} value="" onChange={(e) => { const a = saved.find((s) => s.id === e.target.value); if (a) setAddress(toBilling(a)); }}>
              <option value="">Use a saved address…</option>
              {saved.map((a) => <option key={a.id} value={a.id}>{a.name}, {a.line1}, {a.city}</option>)}
            </select>
          </div>
        )}
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Full name" name="name" autoComplete="name" required maxLength={200} value={address.name} onChange={set("name")} className="sm:col-span-2" />
          <Field label="Phone number" name="phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={30} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} className="sm:col-span-2" />
          <Field label="Company (optional)" name="company" autoComplete="organization" maxLength={200} value={address.company ?? ""} onChange={set("company")} className="sm:col-span-2" />
          <Field label="Address" name="line1" autoComplete="address-line1" required maxLength={200} value={address.line1} onChange={set("line1")} className="sm:col-span-2" />
          <Field label="Address line 2 (optional)" name="line2" autoComplete="address-line2" maxLength={200} value={address.line2 ?? ""} onChange={set("line2")} className="sm:col-span-2" />
          <Field label="City" name="city" autoComplete="address-level2" required maxLength={120} value={address.city} onChange={set("city")} />
          <Field label="Postal code (optional)" name="postalCode" autoComplete="postal-code" maxLength={20} value={address.postalCode ?? ""} onChange={set("postalCode")} />
          <Field label="Region (optional)" name="region" autoComplete="address-level1" maxLength={120} value={address.region ?? ""} onChange={set("region")} />
          <div>
            <label htmlFor="country" className="mb-1 block text-sm font-medium">Country</label>
            <select id="country" name="countryCode" required className={selectClass} value={country} onChange={set("countryCode")}>
              <option value="">Select a country…</option>
              {countries.map((c) => <option key={c} value={c}>{countryName(c)} ({c})</option>)}
            </select>
          </div>
        </div>
        {quoteError && <div className="mt-4"><Notice kind="error">{quoteError}</Notice></div>}
        <p className="mt-3 text-xs text-fg-subtle">Saved addresses are managed in <Link href="/account/addresses" className="underline">your account</Link>.</p>
      </section>

      <section aria-labelledby="consent" className="space-y-3 rounded-store border border-line bg-surface px-5 py-5">
        <h2 id="consent" className="text-lg font-semibold tracking-tight">Before you pay</h2>
        <p className="rounded-store-sm bg-surface-muted px-3 py-2 text-sm text-fg-muted">{LEGAL.withdrawalNotice}</p>
        <label className="block text-sm">
          <span className="font-medium">Notes or requirements for this order <span className="font-normal text-fg-subtle">(optional)</span></span>
          <textarea value={customerNote} onChange={(e) => setCustomerNote(e.target.value)} maxLength={1000} rows={3} className="mt-1 w-full rounded-store-sm border border-line-strong bg-surface px-3 py-2 text-sm" placeholder="For example: the email to deliver the licence to, activation help, or a quantity question. Never put a licence key or password here." />
          <span className="text-xs text-fg-subtle">The Tresbizz team delivers your licence by email after reviewing your order; they see this note.</span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className="mt-0.5 size-4" />
          <span>{LEGAL.termsLabel} <Link href="/terms" className="underline" target="_blank" rel="noopener">Terms of Sale</Link></span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={withdrawal} onChange={(e) => setWithdrawal(e.target.checked)} className="mt-0.5 size-4" />
          <span>{LEGAL.withdrawalLabel}</span>
        </label>
      </section>

      {priceChanged && (
        <div className="flex flex-wrap items-center gap-3 rounded-store-sm border border-warning/40 bg-surface px-3 py-2 text-sm">
          <span>A price in your basket changed.</span>
          <Button type="button" variant="outline" onClick={() => { setErrors([]); void acceptPriceChanges(); }}>Update my basket to the current prices</Button>
        </div>
      )}
      {!verified && (
        <div role="alert" className="space-y-2 rounded-store-sm border border-warning/40 bg-surface px-3 py-3 text-sm">
          <p className="font-medium">Verify your email address to place an order.</p>
          <p className="text-fg-muted">We sent a link to {customer?.email} when you registered. Open it, then come back to this page and press the button again.</p>
          <Button type="button" variant="outline" onClick={() => void resend()} disabled={resent !== "idle"}>{resent === "sent" ? "Verification email sent" : resent === "sending" ? "Sending…" : "Send the link again"}</Button>
        </div>
      )}
      {paymentMethods.length > 1 && (
        <fieldset className="rounded-store border border-line bg-surface px-5 py-4">
          <legend className="px-1 text-sm font-semibold">Payment method</legend>
          <div className="mt-1 flex flex-wrap gap-3">
            {paymentMethods.map((m) => (
              <label key={m.key} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-store-sm border px-4 text-sm ${method === m.key ? "border-primary" : "border-line-strong"}`}>
                <input type="radio" name="paymentMethod" value={m.key} checked={method === m.key} onChange={() => { setMethodChoice(m.key); setErrors([]); setPaypalNotice(null); }} disabled={busy || redirecting} className="size-4" />
                {m.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {paypalNotice && <Notice kind="info">{paypalNotice}</Notice>}
      {errors.length > 0 && <Notice kind="error">{errors.join(" ")}</Notice>}
      <div className="space-y-2">
        {usePaypalButtons ? (
          <>
            <p className="text-sm font-medium">Pay {formatPrice(quote!.totalCents)} with PayPal</p>
            <PayPalButtons clientId={paypal!.clientId} currency={quote!.currency} canStart={paypalCanStart} createOrder={paypalCreateOrder} onApprove={paypalApprove} onCancel={paypalCancel} onError={paypalError} onUnavailable={() => setPaypalFallback(true)} />
            <p className="text-xs text-fg-subtle">PayPal opens in a window. Your order is placed when you continue in PayPal, and nothing is charged until you approve the payment there.</p>
          </>
        ) : (
          <>
            <Button type="submit" size="lg" disabled={!canPlace} className="w-full" aria-busy={busy}>
              {busy ? "Placing your order…" : quote ? `Place order and pay ${formatPrice(quote.totalCents)}${method === "paypal" ? " with PayPal" : ""}` : "Place order and pay"}
            </Button>
            {!quote && <p className="text-xs text-fg-subtle">Choose your billing country to see the total including tax.</p>}
            <p className="text-xs text-fg-subtle">You will be taken to the payment page. Nothing is charged until you pay there.</p>
          </>
        )}
      </div>
    </form>
  );
}

function toBilling(a: SavedAddress): BillingAddress {
  return { name: a.name, company: a.company, line1: a.line1, line2: a.line2, city: a.city, region: a.region, postalCode: a.postalCode, countryCode: a.countryCode, vatId: null };
}

function Summary({ lines, itemCount, onEdit, quote }: { lines: ReturnType<typeof useBasket>["lines"]; itemCount: number; onEdit: () => void; quote: Quote | null }) {
  const subtotal = lines.reduce((s, l) => s + l.lineTotalCents, 0);
  return (
    <section aria-labelledby="order-summary" className="rounded-store border border-line bg-surface">
      <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
        <h2 id="order-summary" className="text-lg font-semibold tracking-tight">
          Order summary <span className="text-sm font-normal text-fg-muted">· {itemCount} {itemCount === 1 ? "item" : "items"}</span>
        </h2>
        <button type="button" onClick={onEdit} className="text-sm text-fg-muted underline hover:text-fg">Edit basket</button>
      </div>
      <ul className="divide-y divide-line px-5">
        {lines.map(({ product, quantity, lineTotalCents }) => (
          <li key={product.id} className="flex items-center gap-4 py-4">
            <ProductVisual category={product.category} className="size-14 shrink-0 rounded-store-sm border border-line" />
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-fg-subtle">{product.publisher}</p>
              <Link href={`/products/${product.slug}`} className="block break-words text-sm font-semibold hover:text-primary hover:underline">{product.name}</Link>
              <p className="font-mono text-xs text-fg-subtle">{quantity} × {formatPrice(product.priceCents)} · excl. tax</p>
            </div>
            <p className="shrink-0 font-mono text-sm tabular-nums">{formatPrice(lineTotalCents)}</p>
          </li>
        ))}
      </ul>
      <dl className="space-y-1 border-t border-line bg-surface-muted px-5 py-4 text-sm">
        <div className="flex justify-between"><dt>Subtotal</dt><dd className="font-mono tabular-nums">{formatPrice(quote ? quote.subtotalCents : subtotal)}</dd></div>
        {quote && quote.discountCents > 0 && (
          <div className="flex justify-between text-success"><dt>Discount{quote.couponCode ? <span className="ml-1 font-mono text-xs">({quote.couponCode})</span> : null}</dt><dd className="font-mono tabular-nums">−{formatPrice(quote.discountCents)}</dd></div>
        )}
        <div className="flex justify-between"><dt>VAT</dt><dd className="font-mono tabular-nums">{quote ? formatPrice(quote.taxCents) : "Calculated once you choose a country"}</dd></div>
        <p className="pt-1 text-xs text-fg-subtle">Prices are in {STORE_CURRENCY} and exclude VAT. {site.vatNote}.</p>
        <div className="flex justify-between border-t border-line pt-2 text-base font-semibold"><dt>Total</dt><dd className="font-mono tabular-nums">{quote ? formatPrice(quote.totalCents) : "—"}</dd></div>
      </dl>
    </section>
  );
}

