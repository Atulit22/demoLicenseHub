// Checkout client logic. No React. The server decides everything that matters (prices, tax, stock, consent validity); this file sends
// what the customer entered, and turns the server's stable error codes and the order's states into plain-language outcomes.

import { api, type ApiResult } from "@/lib/auth/client";
import { currentConsent } from "@/lib/legal";

export interface BillingAddress {
  name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postalCode: string | null;
  countryCode: string;
  vatId: string | null;
}

export interface Quote {
  currency: string;
  subtotalCents: number;
  discountCents: number;
  couponCode: string | null;
  taxCents: number;
  totalCents: number;
  lines: { productName: string; quantity: number; unitPriceCents: number; taxRateBps: number; discountCents: number; taxCents: number; totalCents: number }[];
}

export interface OrderView {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

export const quoteCart = (countryCode: string, couponCode: string | null = null) => api<{ quote: Quote }>("/api/cart/quote", { method: "POST", body: couponCode ? { countryCode, couponCode } : { countryCode } });

export const placeOrder = (address: BillingAddress, idempotencyKey: string, couponCode: string | null = null, customerNote: string | null = null, customerPhone: string | null = null) =>
  api<{ order: OrderView }>("/api/orders", { method: "POST", body: { billingAddress: address, consent: currentConsent(), ...(couponCode ? { couponCode } : {}), ...(customerNote && customerNote.trim() ? { customerNote: customerNote.trim() } : {}), ...(customerPhone && customerPhone.trim() ? { customerPhone: customerPhone.trim() } : {}) }, headers: { "Idempotency-Key": idempotencyKey } });

/** Starts the payment with the chosen method (`provider` = a key from the commerce status; omitted = the shop's default). */
export const startPayment = (orderId: string, idempotencyKey: string, provider?: string) =>
  api<{ payment: { id: string; status: string; provider?: string; providerReference?: string | null }; redirectUrl: string | null }>("/api/payments", { method: "POST", body: provider ? { orderId, provider } : { orderId }, headers: { "Idempotency-Key": idempotencyKey } });

/**
 * After the customer approved at the provider (PayPal), asks OUR server to take the money. The server decides which payment, captures it
 * at the provider and applies the provider's answer; this page then reads the order's state like any other return.
 */
export const capturePayment = (orderId: string) => api<{ captured: boolean; outcome: string }>("/api/payments/capture", { method: "POST", body: { orderId } });

/** The payment key for one attempt with one method: switching method (after a cancel) is a new attempt, never a replay of the old one. */
export const paymentKeyForMethod = (orderKey: string, method: string): string => `${orderKey}-pay-${method}`;

export const getOrder = (orderId: string) => api<{ order: OrderView }>(`/api/orders/${encodeURIComponent(orderId)}`);

export const restoreBasket = (orderId: string) => api<{ restored: number; cancelled: boolean }>(`/api/orders/${encodeURIComponent(orderId)}/restore-basket`, { method: "POST", body: {} });

/** A fresh idempotency key: one per checkout visit, so repeating "Place order" can never make a second order. */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return `co-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The payment key is derived from the order key, so a retry of the same checkout reuses the same payment. */
export const paymentKeyFor = (orderKey: string): string => `${orderKey}-pay`;

/**
 * Plain-language text for a failure to quote, order or pay. The codes are the server's; `message` is the server's own customer-safe
 * sentence when it sends one (payment refusals do). Nothing here reveals internals.
 */
export function checkoutErrorText(code: string, status = 0, message?: string): string {
  switch (code) {
    case "price_changed":
      return "A price changed since you added it to your basket. Check the updated total below and place the order again.";
    case "insufficient_stock":
      return "Sorry, there aren't enough licences left to complete this order. Your basket has not been charged.";
    case "tax_unavailable":
      return "We can't sell to the billing country you chose. Pick another country, or contact support.";
    case "not_orderable":
      // The order error carries the reason as JSON in its first detail: a sold-out product gets its own plain message.
      return notOrderableReason(message) === "out_of_stock" ? "Sorry, a product in your basket just sold out. Remove it to continue. Nothing has been charged." : "One of the products in your basket can't be ordered right now. Remove it and try again.";
    case "empty_cart":
      return "Your basket is empty.";
    case "currency_mismatch":
      return "The items in your basket are priced in different currencies. Order them separately.";
    case "commerce_disabled":
      return "Ordering is not open yet.";
    case "email_not_verified":
      return message ?? "Verify your email address to place an order. We sent you a link when you registered; you can ask for a new one.";
    case "spend_limit":
      return limitReason(message) === "first_order"
        ? "This order is above the limit for a first order. Please order a smaller amount now, or contact support to raise it."
        : "This order would take you over our daily ordering limit. Please try again tomorrow, or contact support.";
    case "payments_not_configured":
      return "Payments are not available yet, so this order can't be paid. Nothing has been charged.";
    case "payment_provider_error":
      return message ?? "The payment service did not respond. Your order is saved; try again in a moment. Nothing has been charged.";
    case "payment_method_unavailable":
      return message ?? "That payment method is not available. Please choose another.";
    case "payment_declined":
      return message ?? "The payment method was declined. Nothing was charged. Please choose another way to pay.";
    case "payment_not_capturable":
      return message ?? "This checkout has closed, so nothing was charged. Please start again.";
    case "payment_conflict":
      return message ?? "A payment for this order was already started. Return to your basket and start again.";
    case "reservation_unavailable":
    case "item_unavailable":
    case "order_not_payable":
    case "order_totals_mismatch":
      return message ?? "This order can no longer be paid. Please return to your basket and start again.";
    case "coupon_invalid":
      return message ?? "That discount code cannot be used.";
    case "rate_limited":
      return "Too many attempts. Please wait a moment and try again.";
    case "authentication_required":
      return "Please sign in to continue.";
    case "invalid_request":
      return message ?? "Some details are missing or not valid. Check the form and try again.";
    case "network_error":
      return "Could not reach the server. Check your connection and try again.";
    default:
      return status >= 500 ? "Something went wrong on our side. Try again in a moment." : "That did not work. Please try again.";
  }
}

function limitReason(detail: string | undefined): string | null {
  try {
    const r = (JSON.parse(detail ?? "null") as { limit?: unknown } | null)?.limit;
    return typeof r === "string" ? r : null;
  } catch {
    return null;
  }
}

function notOrderableReason(detail: string | undefined): string | null {
  try {
    const r = (JSON.parse(detail ?? "null") as { reason?: unknown } | null)?.reason;
    return typeof r === "string" ? r : null;
  } catch {
    return null;
  }
}

// ---------- the return page: what an order's state means for the customer ----------

export type ReturnOutcome =
  | "licence_ready" //   paid and every licence assigned
  | "preparing" //       paid, licence not assigned yet
  | "fulfilment_problem" // paid but fulfilment failed: a person must look
  | "payment_failed" //  failed or cancelled
  | "waiting"; //        no payment result yet

export function returnOutcome(o: Pick<OrderView, "status" | "paymentStatus" | "fulfilmentStatus">): ReturnOutcome {
  if (o.status === "failed" || o.status === "cancelled" || o.paymentStatus === "failed") return "payment_failed";
  if (o.paymentStatus === "paid" || o.status === "paid" || o.status === "processing" || o.status === "fulfilled" || o.status === "completed") {
    if (o.fulfilmentStatus === "fulfilled" || o.status === "fulfilled" || o.status === "completed") return "licence_ready";
    if (o.fulfilmentStatus === "failed") return "fulfilment_problem";
    return "preparing";
  }
  return "waiting";
}

/** How long the return page keeps checking before it tells the customer it is still waiting (and that they can leave). */
export const RETURN_POLL_MS = 2_000;
export const RETURN_GIVE_UP_MS = 120_000;

export type OrderResult = ApiResult<{ order: OrderView }>;
