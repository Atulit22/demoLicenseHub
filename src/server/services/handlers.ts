// The API operations: validation has already happened (route()), the commerce switch is on, and the caller is
// authenticated where required. Each handler calls the domain through a repository and maps the outcome to
// a response. No Prisma and no business rule lives in a route file; routes only pick a handler from here.
//
//   API (route gates) -> handler -> repository -> Prisma -> PostgreSQL
//                              \-> domain rules (src/server/commerce)

import { loadConfig, PAYMENT_HOLD_MARGIN_MS } from "../commerce/config";
import { consentIpHash, parseConsent, parseCustomerNote, parseCustomerPhone, type ConsentInput } from "../commerce/consent";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { clientAddress, consume } from "../rateLimit";
import { errorResponse, } from "../commerce/errors";
import { jsonError, jsonOk, pdfResponse, rateLimitedResponse, route, type ApiDeps, type Handler, type RouteContext, type Session } from "../commerce/http";
import { IgnoredWebhookEvent, isActivityEvent, PaymentNotConfiguredError, PaymentProviderError, unconfiguredPaymentProvider, WebhookVerificationError, type PaymentProvider } from "../commerce/payment";
import { processProviderActivity } from "../repositories/providerCases";
import { checkoutProvider, checkoutProviders, providerForPayment, webhookProvider } from "../commerce/providers";
import { hashToken } from "../commerce/security";
import { isSellable, parseTaxConfig, type TaxConfig } from "../commerce/tax";
import type { CreateOrderError, Order } from "../commerce/order";
import { COUPON_REFUSAL_TEXT } from "../commerce/coupon";
import { fail, isId, isRecord, ok, parseAddCartItem, parseAddress, parseEmail, unknownKeys, type AddressInput, type Result } from "../commerce/validation";
import { log } from "../logger";
import { appendAudit } from "../repositories/adminAudit";
import { raiseException } from "../repositories/opsExceptions";
import { addCartItem, checkStoredCart, clearCartItems, getCart, getOrCreateCart, refreshCartPrices, removeCartItem, setCartItemQuantity, type CartOwner, type MutationResult } from "../repositories/carts";
import { findCustomerAuthById } from "../repositories/auth";
import { createCustomer } from "../repositories/customers";
import { fulfilOrder } from "../repositories/licences";
import { createOrderFromCart, getOrderForCustomer, listOrdersForCustomer, quoteCart } from "../repositories/orders";
import { cancelOrder, restoreBasketFromOrder, type CancelRefusal } from "../repositories/orderCancellation";
import { customerRefundStates } from "../repositories/refunds";
import { listLicencesForCustomerOrder, revealLicence } from "../repositories/customerLicences";
import { captureApprovedPayment, ensureProviderReference, failStartedPayment, findCustomerPaymentForCapture, findOpenProviderPayment, getPaymentByProviderRef, getPaymentForCustomer, settleProviderEvent, startPayment, type CaptureOutcome, type StartPaymentFailure } from "../repositories/payments";
import { newSessionToken } from "../commerce/security";
import { getInvoiceDocument } from "../repositories/business";
import { verifyInvoiceToken } from "../commerce/invoiceLink";
import { renderInvoicePdf } from "../invoices/pdf";
import { readCappedText } from "../security/body";

/** Largest webhook body accepted. Stripe events are a few KB; this leaves ample room and stops a large body being buffered. */
export const WEBHOOK_MAX_BYTES = 256 * 1024;

// ---------- helpers ----------

/** What a customer is told when a payment cannot start. Reasons, ids and row details stay in the server log. */
const PAYMENT_REFUSAL_TEXT: Partial<Record<StartPaymentFailure, string>> = {
  reservation_unavailable: "The licence reserved for this order is no longer available. Please start a new checkout to reserve it again.",
  item_unavailable: "An item in this order is no longer available. Please start a new checkout.",
  order_not_payable: "This order can no longer be paid. Please check your orders or start a new checkout.",
  order_totals_mismatch: "This order could not be verified for payment. Please start a new checkout or contact support.",
};

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** Whose cart this request means: the signed-in customer's, or the holder of an anonymous cart token. */
function cartOwner(request: Request, session: Session | null): CartOwner | null {
  if (session?.kind === "customer") return { customerId: session.id };
  const token = request.headers.get("x-cart-token");
  return token && TOKEN_RE.test(token) ? { sessionTokenHash: hashToken(token) } : null;
}

function idempotencyKey(request: Request): Result<string> {
  const key = request.headers.get("idempotency-key");
  return key && KEY_RE.test(key) ? ok(key) : fail("Idempotency-Key header is required (8 to 128 letters, digits, - or _)");
}

const NO_BODY = (body: unknown): Result<undefined> => (isRecord(body) && Object.keys(body).length === 0 ? ok(undefined) : fail("body must be an empty JSON object"));

const CART_ERROR_STATUS: Record<string, number> = { variant_not_found: 404, not_in_cart: 404, cart_not_found: 404, not_orderable: 422, currency_mismatch: 409, invalid_quantity: 422 };
function cartResponse(r: MutationResult, status = 200): Response {
  if (r.ok) return jsonOk({ cart: r.cart }, status);
  return jsonError(CART_ERROR_STATUS[r.code] ?? 422, r.code, undefined, r.reason ? [r.reason] : undefined);
}

function orderView(o: Order) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    status: o.status,
    paymentStatus: o.paymentStatus,
    fulfilmentStatus: o.fulfilmentStatus,
    currency: o.currency,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    couponCode: o.couponCode,
    taxCents: o.taxCents,
    totalCents: o.totalCents,
    billingAddress: o.billingAddress,
    items: o.items.map((i) => ({ id: i.id, productName: i.productName, variantLabel: i.variantLabel, publisherName: i.publisherName, sku: i.sku, quantity: i.quantity, unitPriceCents: i.unitPriceCents, discountCents: i.discountCents, taxCents: i.taxCents, totalCents: i.totalCents })),
    createdAt: o.createdAt,
  };
}

/** What a customer is told when an order cannot be cancelled. */
const CANCEL_REFUSAL_TEXT: Record<CancelRefusal, string> = {
  order_paid: "This order has been paid, so it cannot be cancelled. Contact support to ask for a refund.",
  payment_in_progress: "A payment for this order is in progress. It can be cancelled once that payment has failed or been settled by support.",
  order_in_fulfilment: "This order is already being fulfilled and cannot be cancelled.",
  order_closed: "This order can no longer be cancelled.",
};

const ORDER_ERROR_STATUS: Record<string, number> = { empty_cart: 422, not_orderable: 422, price_changed: 409, currency_mismatch: 409, tax_unavailable: 422, insufficient_stock: 409, spend_limit: 422, coupon_invalid: 422 };

/** The error answer for a refused order or quote. A refused discount code carries a sentence the customer can read. */
function orderErrorResponse(error: CreateOrderError): Response {
  const message = error.code === "coupon_invalid" ? COUPON_REFUSAL_TEXT[error.reason] : undefined;
  return jsonError(ORDER_ERROR_STATUS[error.code] ?? 422, error.code, message, [JSON.stringify({ ...error, code: undefined })]);
}

/**
 * What POST /api/orders says when the discount code is refused: ONE message whatever the reason (unknown, inactive, expired, used up, minimum,
 * first-order rules), and no reason detail. The customer has normally just seen the specific reason in the quote (cart/quote answers it, behind
 * its own rate limit); this endpoint is where a guesser would learn which codes exist, so it says nothing that tells them apart. The
 * checkout drops the code and shows this message. The reason is logged for support, never the code.
 */
export const ORDER_COUPON_REFUSED_TEXT = "That discount code can't be applied to this order. Check the code and your basket, then try again.";
function orderCreateErrorResponse(error: CreateOrderError): Response {
  if (error.code !== "coupon_invalid") return orderErrorResponse(error);
  log("info", "order.coupon_refused", { reason: error.reason });
  return jsonError(ORDER_ERROR_STATUS.coupon_invalid, "coupon_invalid", ORDER_COUPON_REFUSED_TEXT);
}

/** An optional discount code field: absent/empty = none, otherwise text up to 40 characters (the format is checked by the coupon lookup). */
function parseCouponField(v: unknown, errors: string[]): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > 40) {
    errors.push("couponCode must be text of at most 40 characters");
    return null;
  }
  return v.trim() || null;
}

/** B4: nothing is reserved or charged for an address nobody has proved they own (it also cuts card-testing and fake accounts). */
const EMAIL_NOT_VERIFIED_TEXT = "Verify your email address to place an order. We sent you a link when you registered; you can ask for a new one.";

function taxConfigOf(raw: string | null): TaxConfig | null {
  try {
    return parseTaxConfig(raw);
  } catch (e) {
    log("error", "tax.config_invalid", { message: e instanceof Error ? e.message.slice(0, 120) : "invalid" });
    return null;
  }
}

/** The countries orders can be placed from: exactly those the configured tax rules cover (there is no other source of truth for "where we sell"). */
function sellingCountries(raw: string | null): string[] {
  const tax = taxConfigOf(raw);
  return tax ? [...new Set(tax.rules.filter(isSellable).map((r) => r.country))].sort() : [];
}

/** What the checkout may offer: provider keys and labels (public), and PayPal's public client id for its JavaScript SDK. Never a secret. */
function paymentMethods(config: RouteContext<unknown>["config"], env: Record<string, string | undefined>) {
  const offered = checkoutProviders(config, env);
  const paypal = offered.find((p) => p.key === "paypal") as (PaymentProvider & { clientId?: string; environment?: string }) | undefined;
  return {
    paymentMethods: offered.map((p) => ({ key: p.key, label: p.label ?? (p.key === "stripe" ? "Card" : p.key === "fake" ? "Test payment (development)" : p.key) })),
    ...(paypal?.clientId ? { paypal: { clientId: paypal.clientId, environment: paypal.environment ?? "sandbox" } } : {}),
  };
}

/** What a customer is told when a capture is refused. Codes and provider reasons stay in the server log. */
const CAPTURE_REFUSAL: Record<Exclude<Extract<CaptureOutcome, { ok: false }>["code"], "already_paid">, { status: number; code: string; text: string }> = {
  not_found: { status: 404, code: "not_found", text: "We can't find a payment for this order." },
  not_supported: { status: 404, code: "not_found", text: "This payment does not need confirming." },
  not_capturable: { status: 409, code: "payment_not_capturable", text: "This checkout has closed, so nothing was charged. Please start a new checkout." },
  hold_expired: { status: 409, code: "payment_not_capturable", text: "This checkout took too long and the licence is no longer reserved, so nothing was charged. Please start a new checkout." },
  declined: { status: 402, code: "payment_declined", text: "PayPal declined that payment method. Nothing was charged. Please choose another way to pay in PayPal." },
  provider_error: { status: 502, code: "payment_provider_error", text: "We couldn't confirm the payment with PayPal just now. If it went through, your order updates by itself within a few minutes; otherwise nothing was charged." },
};

// ---------- the handlers ----------

export function buildHandlers(deps: Partial<ApiDeps> = {}) {
  const r = <T = undefined>(spec: Parameters<typeof route<T>>[0]) => route<T>(spec, deps);

  return {
    /**
     * GET /api/commerce/status: public, answers only whether ordering is open (the same switch the commerce routes obey, so the storefront
     * and the server cannot disagree). No reasons are given: what is missing is for administrators (Configuration), not for visitors.
     */
    commerceStatus: r({
      method: "GET",
      auth: "none",
      commerce: "open",
      run: async ({ config }) => jsonOk({ open: config.enabled, countries: config.enabled ? sellingCountries(config.taxRulesJson) : [], ...(config.enabled ? paymentMethods(config, deps.env ?? process.env) : {}) }),
    }),

    /** GET /api/cart: the caller's open cart (404 if none). */
    cartGet: r({
      method: "GET",
      auth: "none",
      run: async ({ request, session, db, now }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        const cart = await getCart(db, owner, now);
        return cart ? jsonOk({ cart }) : jsonError(404, "cart_not_found");
      },
    }),

    /** POST /api/cart: opens a cart. Anonymous callers receive a token ONCE; only its hash is stored. */
    cartCreate: r({
      method: "POST",
      auth: "none",
      parse: NO_BODY,
      run: async ({ request, session, db, now }) => {
        const existing = cartOwner(request, session);
        if (existing) return jsonOk({ cart: await getOrCreateCart(db, existing, now) });
        // Only the creation of a NEW anonymous cart is counted (audit S10/A4): it is the one call that adds a row for a caller who is nobody, so
        // it is what a script would use to fill the Cart table. A caller who already owns a cart, or is signed in, is not affected.
        const spent = await consume(db, "cartCreate", clientAddress(request, deps.env ?? process.env), now, deps.env ?? process.env);
        if (!spent.allowed) return rateLimitedResponse(spent.retryAfterSec);
        const { token, hash } = newSessionToken();
        return jsonOk({ cart: await getOrCreateCart(db, { sessionTokenHash: hash }, now), token }, 201);
      },
    }),

    /** POST /api/cart/items { variantId, quantity }. The price is the database's, never the request's. */
    cartItemsPost: r({
      method: "POST",
      auth: "none",
      parse: parseAddCartItem,
      run: async ({ request, session, input, db, config, now }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        return cartResponse(await addCartItem(db, owner, input.variantId, input.quantity, { commerceEnabled: config.enabled, now }));
      },
    }),

    /** PATCH /api/cart/items/<productId> { quantity } */
    cartItemPatch: r({
      method: "PATCH",
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["quantity"]);
        if (typeof body.quantity !== "number" || !Number.isInteger(body.quantity) || body.quantity < 0 || body.quantity > 99) errors.push("quantity must be a whole number from 0 to 99");
        return errors.length ? fail(...errors) : ok({ quantity: body.quantity as number });
      },
      run: async ({ request, session, input, db, config, now, params }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        if (!isId(params.productId)) return jsonError(400, "invalid_request", "invalid product id");
        return cartResponse(await setCartItemQuantity(db, owner, params.productId, input.quantity, { commerceEnabled: config.enabled, now }));
      },
    }),

    /**
     * POST /api/cart/refresh: the customer saw that a price moved and accepts the current prices. Lines that can still be ordered take the
     * server's price now; nothing is removed. The body is empty: no price ever comes from the client.
     */
    cartRefresh: r({
      method: "POST",
      auth: "none",
      parse: NO_BODY,
      run: async ({ request, session, db, config, now }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        return cartResponse(await refreshCartPrices(db, owner, { commerceEnabled: config.enabled, now }));
      },
    }),

    /** DELETE /api/cart/items/<productId> */
    cartItemDelete: r({
      method: "DELETE",
      auth: "none",
      run: async ({ request, session, db, now, params }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        if (!isId(params.productId)) return jsonError(400, "invalid_request", "invalid product id");
        return cartResponse(await removeCartItem(db, owner, params.productId, now));
      },
    }),

    /** DELETE /api/cart: empties the cart. */
    cartClear: r({
      method: "DELETE",
      auth: "none",
      run: async ({ request, session, db, now }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        return cartResponse(await clearCartItems(db, owner, now));
      },
    }),

    /** GET /api/cart/check: is every line still orderable at the price in the cart? Reads only. */
    cartCheck: r({
      method: "GET",
      auth: "none",
      run: async ({ request, session, db, config, now }) => {
        const owner = cartOwner(request, session);
        if (!owner) return jsonError(401, "cart_token_required");
        const lines = await checkStoredCart(db, owner, config.enabled, now);
        if (!lines) return jsonError(404, "cart_not_found");
        return jsonOk({ ready: lines.length > 0 && lines.every((l) => l.check.status === "ok"), lines: lines.map((l) => ({ productId: l.productId, ...l.check, variantId: undefined })) });
      },
    }),

    /** POST /api/customers: administrator-only (customers:manage). Public registration is POST /api/auth/register. */
    customersPost: r({
      method: "POST",
      auth: "admin",
      permission: "customers:manage",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["email", "name"]);
        const email = parseEmail(body.email);
        if (!email.ok) errors.push(...email.errors);
        if (body.name !== undefined && (typeof body.name !== "string" || body.name.length > 200)) errors.push("name must be text up to 200 characters");
        return errors.length ? fail(...errors) : ok({ email: (email as { value: string }).value, name: (body.name as string | undefined) ?? null });
      },
      run: async ({ input, db }) => {
        const c = await createCustomer(db, input);
        return jsonOk({ customer: { id: c.id, email: c.email, name: c.name } }, 201);
      },
    }),

    // Reading orders stays open when ordering is closed (like the licence list and reveal): the order list is how a customer finds what
    // they already bought, so a closed shop (or a broken tax configuration) must not hide it. Creating and paying stay closed.
    ordersGet: r({
      method: "GET",
      auth: "customer",
      commerce: "open",
      run: async ({ request, session, db }) => {
        const cursor = new URL(request.url).searchParams.get("cursor") ?? undefined;
        if (cursor !== undefined && !isId(cursor)) return jsonError(400, "invalid_request", "invalid cursor");
        const page = await listOrdersForCustomer(db, session!.id, { cursor });
        // Refund state in plain amounts only (no provider reference, no failure detail): "pending" covers requested, processing and awaiting-support.
        const refunds = await customerRefundStates(db, page.orders.map((o) => o.id));
        return jsonOk({ ...page, orders: page.orders.map((o) => ({ ...o, refund: refunds.get(o.id) ?? { refundedCents: 0, pendingCents: 0 } })) });
      },
    }),

    /** GET /api/orders/<id>: only the owner's order; anything else is 404. */
    orderGet: r({
      method: "GET",
      auth: "customer",
      commerce: "open",
      run: async ({ session, db, params }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const order = await getOrderForCustomer(db, session!.id, params.id);
        return order ? jsonOk({ order: orderView(order) }) : jsonError(404, "not_found");
      },
    }),

    /**
     * POST /api/orders/<id>/cancel { reason? }: the signed-in customer cancels their OWN unpaid order. Ownership, state and the
     * reservation release are all decided on the server under the order lock; repeating the call is harmless (200, already: true).
     * A paid order, or one with a payment in progress, answers 409 with a plain-language reason. Someone else's order is a 404.
     */
    orderCancelPost: r({
      method: "POST",
      auth: "customer",
      commerce: "open",
      rateLimit: { name: "orderCancel", by: "session" },
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["reason"]);
        if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 200)) errors.push("reason must be text of at most 200 characters");
        return errors.length ? fail(...errors) : ok({ reason: typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : null });
      },
      run: async ({ session, input, db, params, now }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const out = await cancelOrder(db, { orderId: params.id, actor: { kind: "customer", customerId: session!.id }, reason: input.reason, now });
        if (!out.ok) return out.code === "not_found" ? jsonError(404, "not_found") : jsonError(409, "not_cancellable", CANCEL_REFUSAL_TEXT[out.reason]);
        return jsonOk({ order: orderView(out.order), already: out.already });
      },
    }),

    /**
     * POST /api/cart/quote { countryCode }: what the customer's cart costs in that billing country, tax included. Reads only: nothing is
     * created or reserved. The order itself recomputes everything; these figures are what the checkout previews.
     */
    cartQuote: r<{ countryCode: string; couponCode: string | null }>({
      method: "POST",
      auth: "customer",
      rateLimit: { name: "coupon", by: "session" },
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["countryCode", "couponCode"]);
        if (typeof body.countryCode !== "string" || !/^[A-Z]{2}$/.test(body.countryCode)) errors.push("countryCode must be a two-letter country code");
        const couponCode = parseCouponField(body.couponCode, errors);
        return errors.length ? fail(...errors) : ok({ countryCode: body.countryCode as string, couponCode });
      },
      run: async ({ session, input, db, config, now }) => {
        const taxConfig = taxConfigOf(config.taxRulesJson);
        if (!taxConfig) return jsonError(503, "tax_misconfigured");
        const out = await quoteCart(db, { customerId: session!.id, countryCode: input.countryCode, taxConfig, commerceEnabled: config.enabled, couponCode: input.couponCode, now });
        if (!out.ok) return orderErrorResponse(out.error);
        return jsonOk({ quote: out.quote });
      },
    }),

    /**
     * POST /api/orders/<id>/restore-basket: the customer left the payment page (or the payment failed) and wants their basket back. The
     * order's items return to their cart (lines already there are not doubled); an unpaid order with no payment started is cancelled so its
     * keys return to stock. A paid order is refused. Someone else's order is a 404.
     * An order whose payment is still open at the provider is not cancelled here, but its hosted checkout is closed (expireCheckout), so the
     * abandoned page cannot be paid on top of the new order the restored basket leads to. The provider's expiry event then fails the order and
     * returns its keys through the normal webhook path. Best effort: if the provider cannot be reached, the checkout runs out on its own.
     */
    orderRestoreBasket: r({
      method: "POST",
      auth: "customer",
      parse: NO_BODY,
      run: async ({ session, db, config, params, now }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const out = await restoreBasketFromOrder(db, { customerId: session!.id, orderId: params.id, commerceEnabled: config.enabled, now });
        if (!out.ok) return out.code === "not_found" ? jsonError(404, "not_found") : jsonError(409, "order_paid", "This order has been paid, so it can't be returned to the basket.");
        let checkoutClosed: "expired" | "not_open" | "failed" | null = null;
        if (!out.cancelled) {
          const open = await findOpenProviderPayment(db, session!.id, params.id);
          // The provider recorded ON the payment, whichever providers are offered today.
          const provider = open ? providerForPayment(open.provider, config, deps.env ?? process.env) : null;
          if (open && provider?.expireCheckout && provider.key === open.provider) {
            try {
              checkoutClosed = await provider.expireCheckout(open.providerPaymentId);
            } catch (e) {
              checkoutClosed = "failed";
              log("warn", "payment.checkout_expire_failed", { paymentId: open.id, error: e instanceof PaymentProviderError ? e.reason : e instanceof Error ? e.name : "unknown" });
            }
          } else if (open && provider?.capturePayment && provider.key === open.provider) {
            // A provider where this server takes the money (PayPal) has no "expire" call, and needs none: capture is refused for a payment
            // that is not open. Closing the attempt here makes the abandoned approval page worthless and returns the keys now. If the buyer
            // had in fact just approved in another window and a capture slipped in first, the late-capture path refunds it.
            checkoutClosed = (await failStartedPayment(db, open.id, "checkout_abandoned", now)) ? "expired" : "not_open";
          }
        }
        return jsonOk({ restored: out.restored, cancelled: out.cancelled, ...(checkoutClosed ? { checkoutClosed } : {}) });
      },
    }),

    /** POST /api/orders: creates an order from the customer's server cart. The body is the billing address and the consent. */
    ordersPost: r({
      method: "POST",
      auth: "customer",
      // Per customer first, then per address (see DEFAULT_LIMITS): both are counted before anything is read or written, so a refused request
      // reserves no key, counts no coupon use and leaves no order. A retried request counts too: 10 per 10 minutes is ample for a person.
      rateLimit: [{ name: "orderCreate", by: "session" }, { name: "orderCreateAddress", by: "address" }],
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["billingAddress", "shippingAddress", "consent", "couponCode", "customerNote", "customerPhone"]);
        const consent = parseConsent(body.consent);
        const customerNote = parseCustomerNote(body.customerNote, errors);
        const customerPhone = parseCustomerPhone(body.customerPhone, errors);
        if (!consent.ok) errors.push(...consent.errors);
        const billing = parseAddress(body.billingAddress);
        if (!billing.ok) errors.push(...billing.errors.map((e) => `billingAddress: ${e}`));
        const shipping = body.shippingAddress === undefined ? null : parseAddress(body.shippingAddress);
        if (shipping && !shipping.ok) errors.push(...shipping.errors.map((e) => `shippingAddress: ${e}`));
        const couponCode = parseCouponField(body.couponCode, errors);
        return errors.length ? fail(...errors) : ok({ billingAddress: (billing as { value: AddressInput }).value, shippingAddress: shipping ? (shipping as { value: AddressInput }).value : null, consent: (consent as { value: ConsentInput }).value, couponCode, customerNote, customerPhone });
      },
      run: async ({ request, session, input, db, config, now }) => {
        const key = idempotencyKey(request);
        if (!key.ok) return jsonError(400, "invalid_request", undefined, key.errors);
        if (!(await findCustomerAuthById(db, session!.id))?.emailVerifiedAt) return jsonError(403, "email_not_verified", EMAIL_NOT_VERIFIED_TEXT);
        const taxConfig = taxConfigOf(config.taxRulesJson);
        if (!taxConfig) return jsonError(503, "tax_misconfigured");
        if (input.couponCode) {
          // The same per-customer budget as the quote (the identity is the one route() uses for `by: "session"`), so trying codes through
          // either endpoint draws on one allowance. Spent before the order transaction: a refusal here touches nothing.
          const spent = await consume(db, "coupon", `customer:${session!.id}`, now, deps.env ?? process.env);
          if (!spent.allowed) return rateLimitedResponse(spent.retryAfterSec);
        }
        const result = await createOrderFromCart(db, { customerId: session!.id, idempotencyKey: key.value, billingAddress: input.billingAddress, shippingAddress: input.shippingAddress, taxConfig, commerceEnabled: config.enabled, consent: { ...input.consent, ipHash: consentIpHash(clientAddress(request, deps.env ?? process.env), config.encryptionKey) }, limits: { firstOrderCapCents: config.fraudFirstOrderCapCents, dailySpendCapCents: config.fraudDailySpendCapCents }, couponCode: input.couponCode, customerNote: input.customerNote, customerPhone: input.customerPhone, now });
        if (!result.ok) return orderCreateErrorResponse(result.error);
        return jsonOk({ order: orderView(result.order) }, result.created ? 201 : 200);
      },
    }),

    /**
     * POST /api/payments { orderId } with Idempotency-Key. 503 unless a payment provider is configured. Re-checks the order's reserved
     * keys and extends the hold (config.paymentHoldMs) in the same transaction that creates the payment; 409 with a plain-language
     * message (reservation_unavailable, ...) when the order can no longer be paid, and then no payment is created.
     */
    paymentsPost: r({
      method: "POST",
      auth: "customer",
      rateLimit: { name: "payment", by: "session" },
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["orderId", "provider"]);
        if (!isId(body.orderId)) errors.push("orderId must be a valid id");
        if (body.provider !== undefined && (typeof body.provider !== "string" || !/^[a-z]{2,20}$/.test(body.provider))) errors.push("provider must be the key of an offered payment method");
        return errors.length ? fail(...errors) : ok({ orderId: body.orderId as string, provider: (body.provider as string | undefined) ?? null });
      },
      run: async (ctx) => {
        const { request, session, input, db, config, now } = ctx;
        const key = idempotencyKey(request);
        if (!key.ok) return jsonError(400, "invalid_request", undefined, key.errors);
        if (!(await findCustomerAuthById(db, session!.id))?.emailVerifiedAt) return jsonError(403, "email_not_verified", EMAIL_NOT_VERIFIED_TEXT);
        // The customer's choice among the OFFERED providers (none given = the first one). A provider that is not offered is refused, never
        // replaced by another. Before anything is written.
        const provider = checkoutProvider(config, deps.env ?? process.env, input.provider);
        if (provider === unconfiguredPaymentProvider) return input.provider && config.paymentProviders.length ? jsonError(422, "payment_method_unavailable", "That payment method is not available. Please choose another.") : jsonError(503, "payments_not_configured");
        const started = await startPayment(db, { customerId: session!.id, orderId: input.orderId, idempotencyKey: key.value, provider: provider.key, now, holdMs: config.paymentHoldMs + PAYMENT_HOLD_MARGIN_MS }); // the margin keeps the hold longer than the checkout page (config.ts)
        if (!started.ok) return jsonError(started.code === "order_not_found" ? 404 : 409, started.code, PAYMENT_REFUSAL_TEXT[started.code]);
        let redirectUrl: string | null = null;
        let reference: string | null = started.payment.providerPaymentId;
        if (started.created) {
          let checkout: Awaited<ReturnType<PaymentProvider["createCheckout"]>>;
          try {
            checkout = await provider.createCheckout({
              orderId: started.order.id, paymentId: started.payment.id, orderNumber: started.order.orderNumber, amountCents: started.payment.amountCents, currency: started.payment.currency,
              idempotencyKey: started.payment.idempotencyKey, successUrl: `${config.siteUrl}/checkout/return?order=${started.order.id}`, cancelUrl: `${config.siteUrl}/checkout?cancelled=${started.order.id}`,
            });
          } catch (e) {
            // An UNKNOWN outcome (timeout, dropped connection, 5xx): Stripe may have created the session. The customer is never given a link, so
            // the payment is closed, but if the session is paid anyway its signed webhook carries the payment attempt id and is settled as a late
            // capture (refunded), never lost. A person is told, so it is not silent.
            const unknown = e instanceof PaymentProviderError && e.outcome === "unknown";
            await failStartedPayment(db, started.payment.id, "provider_error", now, unknown ? (tx, orderId) => raiseException(tx, { type: "payment_start_unknown", severity: "warning", summary: "The payment provider did not confirm whether it created a checkout for this order (timeout or provider error). The payment was closed and the customer was not sent to any checkout. If a checkout exists and is paid anyway, its signed event triggers a refund REQUEST (late capture) that is complete only when the provider confirms it; if that event never arrives nothing happens automatically. Check the provider (docs/PAYMENTS-STRIPE.md, \"A payment with no provider reference\").", orderId, paymentId: started.payment.id, detail: { reason: e.reason }, dedupeKey: `payment_start_unknown:${started.payment.id}` }).then(() => undefined) : undefined);
            if (e instanceof PaymentNotConfiguredError) return jsonError(503, "payments_not_configured");
            log("error", "payment.provider_error", { paymentId: started.payment.id, error: e instanceof Error ? e.name : "unknown" });
            return jsonError(502, "payment_provider_error");
          }
          // The provider HAS a checkout now. Its id must be stored before the customer is sent there; if it cannot be, say so instead of
          // pretending success. The payment stays pending (it is not failed: the session may exist and be payable), a person is told, and a
          // signed webhook for the session re-attaches it (bindProviderReference).
          let stored: "attached" | "already" | "conflict" | "error";
          try {
            stored = await ensureProviderReference(db, started.payment.id, provider.key, checkout.providerPaymentId);
          } catch {
            stored = "error";
          }
          if (stored === "conflict" || stored === "error") {
            log("error", "payment.reference_not_stored", { paymentId: started.payment.id, result: stored });
            await raiseException(db, { type: "payment_reference_unsaved", severity: "critical", summary: `A checkout was created at the provider for order ${started.order.orderNumber} but its reference could not be stored (${stored}). The customer was not sent to it. Check the payment at the provider.`, orderId: started.order.id, paymentId: started.payment.id, detail: { result: stored }, dedupeKey: `payment_reference_unsaved:${started.payment.id}` }).catch(() => undefined);
            return jsonError(502, "payment_provider_error");
          }
          redirectUrl = checkout.redirectUrl;
          reference = checkout.providerPaymentId;
        }
        // A repeated request for the same attempt must not switch provider under the customer (the attempt keeps the provider it started with).
        if (!started.created && started.payment.provider !== provider.key) return jsonError(409, "payment_conflict", "A payment for this order was already started with another payment method. Return to the checkout and try again.");
        // providerReference: the provider's own id for this checkout (PayPal's JavaScript SDK needs the PayPal order id). Not a secret.
        return jsonOk({ payment: { id: started.payment.id, orderId: started.payment.orderId, provider: started.payment.provider, status: started.payment.status, amountCents: started.payment.amountCents, currency: started.payment.currency, providerReference: reference }, redirectUrl }, started.created ? 201 : 200);
      },
    }),

    /**
     * POST /api/payments/capture { orderId }: the customer approved the payment at the provider (PayPal: the JavaScript SDK's onApprove, or
     * the return from PayPal's page) and asks this server to take the money. Which payment is captured is decided HERE, from the caller's
     * own order (never from a provider id the browser sends), and the result is the provider's answer to this server, applied through the
     * same event ledger as a webhook. Safe to call repeatedly: one capture at most is ever taken. 200 with the outcome; 402 when the buyer's
     * funding source was declined (they can pick another in PayPal); 409 when the checkout has closed (nothing charged).
     */
    paymentCapture: r({
      method: "POST",
      auth: "customer",
      rateLimit: { name: "payment", by: "session" },
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["orderId"]);
        if (!isId(body.orderId)) errors.push("orderId must be a valid id");
        return errors.length ? fail(...errors) : ok({ orderId: body.orderId as string });
      },
      run: async ({ session, input, db, config, now }) => {
        const payment = await findCustomerPaymentForCapture(db, session!.id, input.orderId);
        if (!payment) return jsonError(404, "not_found");
        const provider = providerForPayment(payment.provider, config, deps.env ?? process.env);
        const out = await captureApprovedPayment(db, provider, payment, now, { siteUrl: config.siteUrl });
        if (out.ok) return jsonOk({ captured: out.outcome.outcome === "applied" || out.outcome.outcome === "duplicate", outcome: out.outcome.outcome, ...("fulfilment" in out.outcome && out.outcome.fulfilment ? { fulfilment: out.outcome.fulfilment } : {}) });
        if (out.code === "already_paid") return jsonOk({ captured: true, outcome: "already_paid" });
        const refusal = CAPTURE_REFUSAL[out.code];
        return jsonError(refusal.status, refusal.code, refusal.text);
      },
    }),

    /** GET /api/payments/<id>: only the owner's payment; anything else is 404. */
    paymentGet: r({
      method: "GET",
      auth: "customer",
      run: async ({ session, db, params }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const p = await getPaymentForCustomer(db, session!.id, params.id);
        return p ? jsonOk({ payment: { id: p.id, orderId: p.orderId, status: p.status, amountCents: p.amountCents, currency: p.currency } }) : jsonError(404, "not_found");
      },
    }),

    /**
     * GET /api/orders/<id>/licences: which licences the customer's own order holds. Never a key. Anything that is not
     * the caller's order is a 404, the same as an order that does not exist. Open even when ordering is closed: a
     * customer keeps access to what they bought.
     */
    licencesGet: r({
      method: "GET",
      auth: "customer",
      commerce: "open",
      run: async ({ session, db, params, now }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const out = await listLicencesForCustomerOrder(db, session!.id, params.id, now);
        return out ? jsonOk({ order: { id: out.orderId, orderNumber: out.orderNumber, fulfilmentStatus: out.fulfilmentStatus }, items: out.items }) : jsonError(404, "not_found");
      },
    }),

    /**
     * POST /api/orders/<id>/licences/<assignmentId>/reveal: the one place a key is returned. Authenticated, owner-only,
     * rate-limited per customer, audited in LicenceAccessLog, and the response is never cached.
     */
    licenceReveal: r({
      method: "POST",
      auth: "customer",
      commerce: "open",
      rateLimit: { name: "reveal", by: "session" },
      parse: NO_BODY,
      run: async ({ session, db, config, params, now }) => {
        if (!isId(params.id) || !isId(params.assignmentId)) return jsonError(404, "not_found");
        if (!config.encryptionKey) return jsonError(503, "licence_delivery_unavailable");
        const out = await revealLicence(db, { customerId: session!.id, orderId: params.id, assignmentId: params.assignmentId, encryptionKey: config.encryptionKey, now });
        if (out.ok) return jsonOk({ licenceKey: out.licenceKey });
        if (out.code === "expired") return jsonError(409, "licence_expired", `This licence key reached the end of its term on ${out.expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC, before it was first shown, so it cannot be shown. Please contact support from this order: we will look into a replacement or a refund.`);
        return jsonError(404, "not_found");
      },
    }),

    /**
     * POST /api/dev/fake-payment { providerPaymentId, outcome: "paid" | "failed" }: DEVELOPMENT ONLY. Stands in for the fake provider's hosted
     * payment page: it sends the payment's outcome through the SAME processing a signed webhook uses. 404 in production and whenever the
     * configured payment provider is not "fake", so it cannot exist next to a real provider.
     */
    devFakePayment: r<{ providerPaymentId: string; outcome: "paid" | "failed" }>({
      method: "POST",
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["providerPaymentId", "outcome"]);
        if (typeof body.providerPaymentId !== "string" || !/^fake_pay_[0-9a-f]{24}$/.test(body.providerPaymentId)) errors.push("providerPaymentId is not valid");
        if (body.outcome !== "paid" && body.outcome !== "failed") errors.push("outcome must be paid or failed");
        return errors.length ? fail(...errors) : ok({ providerPaymentId: body.providerPaymentId as string, outcome: body.outcome as "paid" | "failed" });
      },
      run: async ({ input, db, config, now }) => {
        const env = deps.env ?? process.env;
        if (env.NODE_ENV === "production" || !config.paymentProviders.includes("fake") || !config.paymentWebhookSecret) return jsonError(404, "not_found");
        const payment = await getPaymentByProviderRef(db, "fake", input.providerPaymentId);
        if (!payment) return jsonError(404, "unknown_payment");
        const fake = createFakePaymentProvider({ webhookSecret: config.paymentWebhookSecret });
        const { rawBody, headers } = fake.signEvent({ type: input.outcome === "paid" ? "payment.paid" : "payment.failed", providerPaymentId: input.providerPaymentId, amountCents: payment.amountCents, currency: payment.currency as never, ...(input.outcome === "failed" ? { failureCode: "declined" } : {}) });
        const event = fake.verifyWebhook({ rawBody, headers });
        const outcome = await settleProviderEvent(db, "fake", event, now, { provider: fake, siteUrl: config.siteUrl });
        return jsonOk({ outcome: outcome.outcome });
      },
    }),

    /**
     * GET /api/orders/<id>/invoice: the PDF invoice of the caller's own PAID order (issued on first request for an order paid before
     * invoices existed). Anyone else's order, or an unpaid one, is a 404. Never cached.
     */
    invoiceGet: r({
      method: "GET",
      auth: "customer",
      commerce: "open",
      run: async ({ session, db, params, now }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const doc = await getInvoiceDocument(db, params.id, session!.id, now);
        if (!doc) return jsonError(404, "not_found");
        return pdfResponse(await renderInvoicePdf(doc), `invoice-${doc.number}.pdf`);
      },
    }),

    /**
     * GET /api/invoices/<token>: the invoice PDF of a PAID order for the signed link in the customer's confirmation email. The token (HMAC over the order id
     * and an expiry, see commerce/invoiceLink.ts) is the only credential: a bad, tampered or expired one is a plain 404, as is an order with no invoice
     * (unpaid, cancelled). It never reveals the order, a licence or anything but the PDF. Not gated by the commerce switch: a paid customer keeps access.
     */
    invoiceLinkGet: r({
      method: "GET",
      auth: "none",
      commerce: "open",
      rateLimit: { name: "invoiceLink", by: "address" },
      run: async ({ db, params, config, now }) => {
        if (!config.encryptionKey) return jsonError(404, "not_found");
        const orderId = verifyInvoiceToken(params.token, now, config.encryptionKey);
        if (!orderId) return jsonError(404, "not_found");
        const doc = await getInvoiceDocument(db, orderId, null, now);
        if (!doc) return jsonError(404, "not_found");
        return pdfResponse(await renderInvoicePdf(doc), `invoice-${doc.number}.pdf`);
      },
    }),

    /** POST /api/fulfilment { orderId }: administrator-only. */
    fulfilmentPost: r({
      method: "POST",
      auth: "admin",
      permission: "licences:manage",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = unknownKeys(body, ["orderId", "keys"]);
        if (!isId(body.orderId)) errors.push("orderId must be a valid id");
        // keys (optional): { "<orderItemId>": ["<inventoryId>", ...] }, the specific keys staff chose for those lines.
        let keys: Record<string, string[]> | undefined;
        if (body.keys !== undefined) {
          if (!isRecord(body.keys) || Object.keys(body.keys).length > 50) errors.push("keys must be an object of order item id to a list of key ids");
          else {
            keys = {};
            for (const [item, list] of Object.entries(body.keys)) {
              if (!isId(item) || !Array.isArray(list) || list.length < 1 || list.length > 100 || !list.every((k) => isId(k))) errors.push("keys must be an object of order item id to a list of key ids");
              else keys[item] = list as string[];
            }
          }
        }
        return errors.length ? fail(...errors) : ok({ orderId: body.orderId as string, ...(keys && Object.keys(keys).length ? { keys } : {}) });
      },
      run: async ({ session, input, db, config, now }) => {
        // This is the ONLY place a key is assigned to a customer: the manual approval. Only a signed-in administrator with licences:manage reaches
        // it, and without an explicit key for every line nothing is completed (fulfilOrder refuses).
        const out = await fulfilOrder(db, input.orderId, { id: `admin:${session!.id}` }, now, undefined, { siteUrl: config.siteUrl }, input.keys);
        if (out.ok) {
          // The approval is the control step of manual fulfilment, so it is audited: who (the audit actor), which order, WHICH inventory entries they
          // selected and when. (Inventory ids are not secrets; key values never appear anywhere here.) Repeating an approval that already happened is
          // not a new action.
          if (!out.already) {
            const admin = await db.adminUser.findUnique({ where: { id: session!.id }, select: { email: true } }).catch(() => null);
            await appendAudit(db, { adminId: session!.id, adminEmail: admin?.email ?? "unknown", correlationId: null }, { action: "order.fulfil", entityType: "Order", entityId: input.orderId, metadata: { orderNumber: out.order.orderNumber, fulfilledAt: now.toISOString(), keyIds: Object.values(input.keys ?? {}).flat() } })
              .catch((e: unknown) => log("error", "fulfilment.audit_failed", { error: e instanceof Error ? e.name : "unknown" }));
          }
          return jsonOk({ order: orderView(out.order), already: out.already });
        }
        const status = { order_not_found: 404, order_not_ready: 409, insufficient_stock: 409, unfulfillable_item: 422, invalid_choice: 422 }[out.code];
        return jsonError(status, out.code, out.code === "invalid_choice" ? out.message : undefined);
      },
    }),

    /**
     * POST /api/payments/webhook/<provider>. Provider-to-server: no Origin or session applies; the provider's
     * signature over the RAW body is the credential, and nothing is trusted before it verifies.
     */
    webhook: (async (request: Request, ctx?: { params: Promise<Record<string, string>> }) => {
      const d = { ...(await import("../commerce/http")).defaultDeps(), ...deps };
      const config = loadConfig(d.env);
      try {
        const key = ctx ? (await ctx.params).provider : "";
        // Each provider has its own endpoint (/api/payments/webhook/stripe, /paypal); several can be live at once.
        const provider = webhookProvider(key, config, d.env);
        // Capped while reading (declared length first, then counted bytes): an oversized body is refused without being buffered.
        const body = await readCappedText(request, WEBHOOK_MAX_BYTES);
        if (!body.ok) return jsonError(body.reason === "too_large" ? 413 : 400, body.reason === "too_large" ? "body_too_large" : "unreadable_body");
        const rawBody = body.text;
        let event: Awaited<ReturnType<PaymentProvider["verifyWebhook"]>>;
        try {
          event = await provider.verifyWebhook({ rawBody, headers: Object.fromEntries(request.headers) });
        } catch (e) {
          // The provider could not be asked to verify (PayPal verifies by an authenticated call): never acknowledge unverified; it retries.
          if (e instanceof PaymentProviderError) {
            log("warn", "payment.webhook.verify_unavailable", { provider: provider.key, reason: e.reason });
            return jsonError(503, "verification_unavailable");
          }
          throw e;
        }
        if (isActivityEvent(event)) {
          // A refund or dispute Tresbizz did not make. It is acknowledged (2xx) only once it is durably recorded or proven not to be ours; if the
          // provider cannot be read, or the write fails, the answer is a retryable 503 and the provider sends the notice again.
          try {
            const out = await processProviderActivity(await d.db(), provider, event, d.now(), { alertEmails: config.opsAlertEmails, siteUrl: config.siteUrl });
            return jsonOk({ outcome: out.outcome, ...(out.outcome === "ignored" ? { reason: out.reason } : {}), ...(out.outcome === "recorded" ? { case: out.caseId, classification: out.classification, matched: out.matched } : {}) });
          } catch (e) {
            if (e instanceof PaymentProviderError) return jsonError(503, "provider_lookup_failed");
            log("error", "provider.activity.not_recorded", { provider: provider.key, error: e instanceof Error ? e.name : "unknown" });
            return jsonError(503, "activity_not_recorded");
          }
        }
        const outcome = await settleProviderEvent(await d.db(), provider.key, event, d.now(), { provider, siteUrl: config.siteUrl });
        if (outcome.outcome === "unknown_payment") return jsonError(404, "unknown_payment");
        if (outcome.outcome === "unknown_refund") return jsonError(404, "unknown_refund");
        if (outcome.outcome === "rejected") return jsonError(422, "event_rejected");
        if (event.approved && (outcome.outcome === "applied" || outcome.outcome === "duplicate" || outcome.outcome === "ignored")) {
          // The buyer approved at the provider but the page may never have come back (closed tab, lost connection). Capture here under exactly
          // the rules the checkout page uses. A capture whose outcome is unknown answers 503 so the provider resends and it is tried again.
          const payment = await getPaymentByProviderRef(await d.db(), provider.key, event.providerPaymentId);
          if (!payment) return jsonError(404, "unknown_payment");
          const captured = await captureApprovedPayment(await d.db(), provider, payment, d.now(), { siteUrl: config.siteUrl });
          if (!captured.ok && captured.code === "provider_error") return jsonError(503, "capture_unavailable");
          return jsonOk({ outcome: captured.ok ? captured.outcome.outcome : "not_captured", ...(captured.ok ? {} : { reason: captured.code }) });
        }
        return jsonOk({ outcome: outcome.outcome, ...(outcome.fulfilment ? { fulfilment: outcome.fulfilment } : {}) });
      } catch (e) {
        if (e instanceof PaymentNotConfiguredError) return jsonError(503, "payments_not_configured");
        if (e instanceof WebhookVerificationError) return jsonError(400, "invalid_signature");
        if (e instanceof IgnoredWebhookEvent) return jsonOk({ outcome: "ignored" });
        return errorResponse(e, "POST webhook");
      }
    }) as Handler,
  };
}

export type Handlers = ReturnType<typeof buildHandlers>;
