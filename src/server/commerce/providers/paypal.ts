// PayPal adapter behind PaymentProvider: PayPal Checkout with the Orders v2 API (intent CAPTURE). Talks to the PayPal REST API with
// fetch (no SDK on the server). The browser side is PayPal's JavaScript SDK (components/basket/PayPalButtons.tsx) or, if that cannot
// load, a plain redirect to PayPal's approval page. Either way the browser only APPROVES; this server captures, and only this server's
// answer from PayPal (or a verified webhook) can make an order paid. See docs/PAYMENTS-PAYPAL.md.
//
// Mapping:
//   providerPaymentId                     = the PayPal order id (stable for the whole payment)
//   transactionId                         = the PayPal capture id (stored on the payment for reconciliation; refunds go to it)
//   CHECKOUT.ORDER.APPROVED               -> payment.pending with approved=true: the server then captures (payments.ts confirmApproval),
//                                            but only while the payment is open and its keys are still held
//   capture answer / PAYMENT.CAPTURE.COMPLETED                 -> payment.paid
//   PAYMENT.CAPTURE.PENDING               -> payment.pending (money in flight: never closed by the stale-payment job as "uncaptured")
//   PAYMENT.CAPTURE.DENIED / DECLINED     -> payment.failed ; CHECKOUT.PAYMENT-APPROVAL.REVERSED -> payment.failed
//   PAYMENT.CAPTURE.REFUNDED with Tresbizz's custom_id -> refund.succeeded ; PAYMENT.REFUND.FAILED with it -> refund.failed
//   PAYMENT.CAPTURE.REFUNDED without it, PAYMENT.CAPTURE.REVERSED, CUSTOMER.DISPUTE.* -> refund.activity / dispute.activity (a NOTICE:
//     resolveActivity reads the object back from PayPal; nothing is derived from the event body)
//   anything else                         -> IgnoredWebhookEvent (answered 200; nothing changes)
// Every write sends PayPal-Request-Id, so a retried request cannot create, capture or refund twice.

import type { Currency } from "../money";
import { IgnoredWebhookEvent, PaymentProviderError, WebhookVerificationError, type CreateCheckoutInput, type PaymentProvider, type ProviderActivityEvent, type ProviderEvent, type ProviderPaymentState, type ResolvedActivity } from "../payment";

export type PayPalEnvironment = "sandbox" | "live";
export const PAYPAL_API: Record<PayPalEnvironment, string> = { sandbox: "https://api-m.sandbox.paypal.com", live: "https://api-m.paypal.com" };

/** Default time allowed for one PayPal API call before it is abandoned (outcome then unknown). */
export const PAYPAL_TIMEOUT_MS = 20_000;

/**
 * Currencies with two decimal places that PayPal accepts. Zero-decimal currencies (JPY, HUF, TWD) are refused rather than guessed: the
 * shop's minor units would not match PayPal's.
 */
export const PAYPAL_CURRENCIES = new Set(["AUD", "BRL", "CAD", "CNY", "CZK", "DKK", "EUR", "HKD", "ILS", "MYR", "MXN", "NZD", "NOK", "PHP", "PLN", "GBP", "SGD", "SEK", "CHF", "THB", "USD"]);

/**
 * PayPal retries a webhook for up to three days. Whether a retry carries a new transmission time is not documented, so the window is wide
 * enough for every retry; replays inside it are harmless (the (provider, event id) ledger applies each event once).
 */
const TRANSMISSION_WINDOW_MS = 4 * 24 * 3_600_000;

type Fetch = typeof fetch;

export interface PayPalOptions {
  clientId: string;
  clientSecret: string;
  /** The id of the webhook registered in the PayPal developer dashboard for this site (not a secret, but environment-specific). */
  webhookId: string;
  environment: PayPalEnvironment;
  /**
   * Optional: the merchant account id (PayPal Business > Account settings > Business information > Merchant ID) that must be the payee of every
   * order. When set, an order paid to any other merchant is refused (PaymentProviderError payee_mismatch) wherever PayPal's state is read.
   */
  merchantId?: string;
  /** Shown on PayPal's page. */
  brandName?: string;
  timeoutMs?: number;
  fetch?: Fetch;
  now?: () => Date;
}

const ORDER_ID_RE = /^[A-Za-z0-9]{5,36}$/;
const OBJECT_ID_RE = /^[A-Za-z0-9_-]{3,100}$/;
const LOCAL_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Provider text that may end up in a record or an email: short, plain characters only. */
const plain = (v: unknown, n = 60): string | null => (typeof v === "string" && v ? v.replace(/[^A-Za-z0-9_. -]/g, "").slice(0, n) || null : null);

// ---------- money ----------

/** 1234 -> "12.34". Integer arithmetic only. */
export function centsToPayPal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError("amount must be a non-negative integer number of cents");
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** "12.34" / "12.3" / "12" -> 1234 / 1230 / 1200. Anything else (signs, exponents, more decimals) is null. */
export function payPalToCents(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,12}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, frac = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

interface Amount {
  currency_code?: unknown;
  value?: unknown;
}
function amountOf(a: Amount | undefined | null): { cents: number; currency: Currency } | null {
  const cents = payPalToCents(a?.value);
  return cents !== null && typeof a?.currency_code === "string" && /^[A-Z]{3}$/.test(a.currency_code) ? { cents, currency: a.currency_code } : null;
}

// ---------- custom_id markers (written by Tresbizz on its own authenticated API calls; read only after a webhook verified) ----------

/** On the purchase unit: which local payment attempt and order this PayPal order belongs to. */
export const paymentMarker = (paymentId: string, orderId: string) => `${paymentId}.${orderId}`;
export function parsePaymentMarker(v: unknown): { paymentId: string; orderId: string } | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{8,64})$/.exec(v);
  return m ? { paymentId: m[1], orderId: m[2] } : undefined;
}
/** On a refund: the Tresbizz refund id and the PayPal order it refunds. PayPal order ids contain no underscore. */
export const refundMarker = (refundId: string, paypalOrderId: string) => `lh_${refundId}_${paypalOrderId}`;
export function parseRefundMarker(v: unknown): { refundId: string; paypalOrderId: string } | null {
  if (typeof v !== "string") return null;
  const m = /^lh_([A-Za-z0-9-]{8,64})_([A-Za-z0-9]{5,36})$/.exec(v);
  return m ? { refundId: m[1], paypalOrderId: m[2] } : null;
}

// ---------- API errors ----------

/**
 * PayPal answered with an error. A 4xx means PayPal did nothing ("not_done"); a 5xx means the outcome is unknown and only a retry with the
 * same PayPal-Request-Id (or a lookup) is safe. `reason` is PayPal's issue code (ORDER_ALREADY_CAPTURED, INSTRUMENT_DECLINED, ...).
 */
export class PayPalApiError extends PaymentProviderError {
  readonly status: number;
  readonly issue: string | null;
  constructor(status: number, issue: string | null) {
    super(status >= 500 ? "unknown" : "not_done", status >= 500 ? "provider_5xx" : status === 429 ? "rate_limited" : (issue ?? `http_${status}`), `PayPal API error ${status}${issue ? ` (${issue})` : ""}`);
    this.name = "PayPalApiError";
    this.status = status;
    this.issue = issue;
  }
}

// ---------- order -> state ----------

interface Capture {
  id?: unknown;
  status?: unknown;
  amount?: Amount;
  custom_id?: unknown;
  supplementary_data?: { related_ids?: { order_id?: unknown } };
  links?: { rel?: unknown; href?: unknown }[];
}
interface PurchaseUnit {
  payee?: { merchant_id?: unknown };
  reference_id?: unknown;
  custom_id?: unknown;
  amount?: Amount;
  payments?: { captures?: Capture[]; refunds?: { id?: unknown; status?: unknown; custom_id?: unknown; amount?: Amount }[] };
}
interface PayPalOrder {
  id?: unknown;
  status?: unknown;
  purchase_units?: PurchaseUnit[];
  links?: { rel?: unknown; href?: unknown }[];
}

const SETTLED_CAPTURE = new Set(["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED"]);

/** What a PayPal order says about the money. Exported for tests. */
export function orderState(o: PayPalOrder, merchantId?: string): ProviderPaymentState & { captureId: string | null; captureStatus: string | null; paymentRef?: { paymentId: string; orderId: string } } {
  const unit = o.purchase_units?.[0];
  const unitAmount = amountOf(unit?.amount);
  if (!unit || !unitAmount) throw new PaymentProviderError("unknown", "malformed_response", "PayPal returned an order of an unexpected shape");
  // Merchant verification: money must go to OUR account. PayPal reports the payee on the order; a different merchant id is refused outright.
  // (A payee that PayPal omits is not treated as a mismatch: the sandbox run, docs/PAYMENTS-PAYPAL.md section 4, confirms PayPal sends it.)
  const payee = unit.payee?.merchant_id;
  if (merchantId && typeof payee === "string" && payee !== merchantId) throw new PaymentProviderError("not_done", "payee_mismatch", "PayPal order is payable to a different merchant account");
  const captures = Array.isArray(unit.payments?.captures) ? unit.payments!.captures! : [];
  // A settled capture wins; otherwise the most recent one says where the money is.
  const capture = captures.find((c) => typeof c.status === "string" && SETTLED_CAPTURE.has(c.status)) ?? captures[captures.length - 1];
  const paymentRef = parsePaymentMarker(unit.custom_id);
  const base = { amountCents: unitAmount.cents, currency: unitAmount.currency, paymentRef };
  if (capture) {
    const st = typeof capture.status === "string" ? capture.status : "";
    const amt = amountOf(capture.amount) ?? unitAmount;
    const captureId = typeof capture.id === "string" && OBJECT_ID_RE.test(capture.id) ? capture.id : null;
    const common = { ...base, amountCents: amt.cents, currency: amt.currency, captureId, captureStatus: st, transactionId: captureId };
    if (SETTLED_CAPTURE.has(st)) return { ...common, status: "paid" };
    if (st === "PENDING") return { ...common, status: "pending" };
    if (st === "DECLINED" || st === "FAILED") return { ...common, status: "failed" };
    return { ...common, status: "pending" }; // an unknown capture status: money may be moving; never assumed failed
  }
  // No capture: no money has moved. Tresbizz is the only party that can capture it.
  if (o.status === "VOIDED") return { ...base, status: "failed", captureId: null, captureStatus: null, uncaptured: true };
  return { ...base, status: "pending", captureId: null, captureStatus: null, uncaptured: true };
}

function stateToEvent(orderId: string, s: ReturnType<typeof orderState>): ProviderEvent {
  const type = s.status === "paid" ? "payment.paid" : s.status === "failed" ? "payment.failed" : "payment.pending";
  return {
    // Deterministic: the same capture in the same state is the same event, so a repeated capture (browser + webhook + retry) is a duplicate.
    id: `pp_capture_${s.captureId ?? orderId}_${s.captureStatus ?? (s.uncaptured ? "UNCAPTURED" : "NONE")}`,
    type,
    providerPaymentId: orderId,
    amountCents: s.amountCents,
    currency: s.currency,
    ...(s.paymentRef ? { paymentRef: s.paymentRef } : {}),
    ...(s.transactionId ? { transactionId: s.transactionId } : {}),
    ...(type === "payment.failed" ? { failureCode: s.captureStatus ? `capture_${s.captureStatus.toLowerCase()}` : "order_voided" } : {}),
  };
}

const linkTo = (links: { rel?: unknown; href?: unknown }[] | undefined, rel: string): string | null => {
  const l = links?.find((x) => x.rel === rel && typeof x.href === "string");
  return l ? (l.href as string) : null;
};
/** The last path segment of a PayPal HATEOAS link of the given kind (".../v2/checkout/orders/{id}" -> id). */
const idFromLink = (href: string | null, kind: "orders" | "captures"): string | null => {
  const m = href ? new RegExp(`/v2/(?:checkout|payments)/${kind}/([A-Za-z0-9_-]{3,100})(?:[/?#]|$)`).exec(href) : null;
  return m ? m[1] : null;
};

// ---------- the provider ----------

export interface PayPalProvider extends PaymentProvider {
  readonly environment: PayPalEnvironment;
  /** The client id the browser SDK loads with (public by design). */
  readonly clientId: string;
  /** PayPal verifies by an authenticated call to PayPal: always asynchronous. */
  verifyWebhook(input: { rawBody: string; headers: Readonly<Record<string, string | undefined>> }): Promise<ProviderEvent | ProviderActivityEvent>;
  capturePayment(input: { providerPaymentId: string; idempotencyKey: string }): Promise<ProviderEvent>;
  paymentSummary(providerPaymentId: string): Promise<ProviderPaymentState & { refundedCents: number }>;
}

export function createPayPalProvider(o: PayPalOptions): PayPalProvider {
  // Resolved at call time: the provider is cached per credential set (providers/index.ts), so it must not pin the fetch it was created with.
  const f: Fetch = (input, init) => (o.fetch ?? globalThis.fetch)(input, init);
  const now = o.now ?? (() => new Date());
  const base = PAYPAL_API[o.environment];
  let token: { value: string; until: number } | null = null;

  async function send(method: "GET" | "POST", url: string, headers: Record<string, string>, body?: string): Promise<Response> {
    try {
      return await f(url, { method, headers, body, signal: AbortSignal.timeout(o.timeoutMs ?? PAYPAL_TIMEOUT_MS) });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new PaymentProviderError("unknown", timedOut ? "timeout" : "network", timedOut ? "PayPal did not answer in time" : "PayPal could not be reached");
    }
  }

  async function accessToken(): Promise<string> {
    if (token && token.until > now().getTime()) return token.value;
    const res = await send("POST", `${base}/v1/oauth2/token`, { Authorization: `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, "grant_type=client_credentials");
    const data = (await res.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown };
    // 401 here = wrong client id/secret, or credentials of the other environment: nothing was done, and retrying will not help.
    if (!res.ok || typeof data.access_token !== "string") throw new PayPalApiError(res.status >= 400 ? res.status : 502, res.status === 401 ? "invalid_client" : "token_unavailable");
    const ttlS = typeof data.expires_in === "number" && data.expires_in > 120 ? data.expires_in : 300;
    token = { value: data.access_token, until: now().getTime() + (ttlS - 60) * 1000 };
    return token.value;
  }

  async function call<T>(method: "GET" | "POST", path: string, opts: { body?: unknown; rawBody?: string; requestId?: string } = {}, retried = false): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${await accessToken()}`, Accept: "application/json" };
    const payload = opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      headers.Prefer = "return=representation";
    }
    if (opts.requestId) headers["PayPal-Request-Id"] = opts.requestId;
    const res = await send(method, `${base}${path}`, headers, payload);
    const data = (await res.json().catch(() => ({}))) as { name?: unknown; details?: { issue?: unknown }[] } & T;
    if (res.status === 401 && !retried) {
      // An expired or revoked token: fetch a new one and repeat ONCE (a POST repeats with the same PayPal-Request-Id, so it cannot act twice).
      token = null;
      return call<T>(method, path, opts, true);
    }
    if (!res.ok) {
      const issue = typeof data.details?.[0]?.issue === "string" ? data.details[0].issue : typeof data.name === "string" ? data.name : null;
      throw new PayPalApiError(res.status, plain(issue, 60));
    }
    return data;
  }

  const getOrder = (id: string) => call<PayPalOrder>("GET", `/v2/checkout/orders/${encodeURIComponent(id)}`);
  const assertOrderId = (id: string) => {
    if (!ORDER_ID_RE.test(id)) throw new PaymentProviderError("not_done", "invalid_reference", "not a PayPal order id");
  };

  async function readCaptureOrder(captureId: string): Promise<{ orderId: string | null; amount: { cents: number; currency: Currency } | null }> {
    const c = await call<Capture>("GET", `/v2/payments/captures/${encodeURIComponent(captureId)}`);
    const rel = c.supplementary_data?.related_ids?.order_id;
    const orderId = typeof rel === "string" && ORDER_ID_RE.test(rel) ? rel : idFromLink(linkTo(c.links, "up"), "orders");
    return { orderId, amount: amountOf(c.amount) };
  }

  return {
    key: "paypal",
    label: "PayPal",
    environment: o.environment,
    clientId: o.clientId,

    async createCheckout(input: CreateCheckoutInput) {
      if (!PAYPAL_CURRENCIES.has(input.currency)) throw new PaymentProviderError("not_done", "unsupported_currency", `PayPal is not offered for ${input.currency}`);
      const order = await call<PayPalOrder>(
        "POST",
        "/v2/checkout/orders",
        {
          requestId: `create-${input.idempotencyKey}`,
          body: {
            intent: "CAPTURE",
            purchase_units: [
              {
                reference_id: input.orderId.slice(0, 256),
                description: `Tresbizz order ${input.orderNumber}`.slice(0, 127),
                // Which local attempt this is: it comes back on the order and its captures, so an order whose id was never stored can be matched.
                ...(input.paymentId ? { custom_id: paymentMarker(input.paymentId, input.orderId) } : {}),
                amount: { currency_code: input.currency, value: centsToPayPal(input.amountCents) },
              },
            ],
            payment_source: {
              paypal: {
                experience_context: {
                  return_url: input.successUrl,
                  cancel_url: input.cancelUrl,
                  user_action: "PAY_NOW",
                  shipping_preference: "NO_SHIPPING", // licence keys are digital: PayPal must not ask for or show a delivery address
                  ...(o.brandName ? { brand_name: o.brandName.slice(0, 127) } : {}),
                },
              },
            },
          },
        },
      );
      if (typeof order.id !== "string" || !ORDER_ID_RE.test(order.id)) throw new PaymentProviderError("unknown", "malformed_response", "PayPal returned an order without a usable id");
      return { providerPaymentId: order.id, redirectUrl: linkTo(order.links, "payer-action") ?? linkTo(order.links, "approve") };
    },

    async retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState> {
      assertOrderId(providerPaymentId);
      const s = orderState(await getOrder(providerPaymentId), o.merchantId);
      return { status: s.status, amountCents: s.amountCents, currency: s.currency, transactionId: s.transactionId ?? null, ...(s.uncaptured ? { uncaptured: true } : {}) };
    },

    async paymentSummary(providerPaymentId: string) {
      assertOrderId(providerPaymentId);
      const order = await getOrder(providerPaymentId);
      const st = orderState(order, o.merchantId);
      let refundedCents = 0;
      for (const r of order.purchase_units?.[0]?.payments?.refunds ?? []) {
        if (r.status !== "COMPLETED") continue;
        const a = amountOf((r as { amount?: Amount }).amount);
        if (!a) throw new PaymentProviderError("unknown", "malformed_response", "PayPal returned a refund without an amount");
        refundedCents += a.cents;
      }
      return { status: st.status, amountCents: st.amountCents, currency: st.currency, transactionId: st.transactionId ?? null, ...(st.uncaptured ? { uncaptured: true } : {}), refundedCents };
    },

    async capturePayment({ providerPaymentId, idempotencyKey }) {
      assertOrderId(providerPaymentId);
      try {
        const captured = await call<PayPalOrder>("POST", `/v2/checkout/orders/${encodeURIComponent(providerPaymentId)}/capture`, { rawBody: "{}", requestId: `capture-${idempotencyKey}` });
        return stateToEvent(providerPaymentId, orderState(captured, o.merchantId));
      } catch (e) {
        // Already captured (a second tab, the webhook path, a retry past PayPal's idempotency window): report the EXISTING capture. A
        // timeout or 5xx may also have captured: look before reporting anything. A refusal (declined instrument, not approved) is rethrown.
        const alreadyOrUnknown = e instanceof PayPalApiError ? e.issue === "ORDER_ALREADY_CAPTURED" || e.outcome === "unknown" : e instanceof PaymentProviderError && e.outcome === "unknown";
        if (!alreadyOrUnknown) throw e;
        const s = orderState(await getOrder(providerPaymentId), o.merchantId);
        if (s.status === "pending" && s.uncaptured) throw e; // still nothing captured: the original error stands
        return stateToEvent(providerPaymentId, s);
      }
    },

    async refundPayment(input) {
      assertOrderId(input.providerPaymentId);
      const order = await getOrder(input.providerPaymentId);
      const s = orderState(order, o.merchantId);
      if (s.status !== "paid" || !s.captureId) throw new PayPalApiError(409, "no_completed_capture");
      const marker = refundMarker(input.idempotencyKey, input.providerPaymentId);
      const asResult = (r: { id?: unknown; status?: unknown }) => {
        if (typeof r.id !== "string" || !OBJECT_ID_RE.test(r.id)) throw new PaymentProviderError("unknown", "malformed_response", "PayPal returned a refund without a usable id");
        if (r.status === "FAILED" || r.status === "CANCELLED") throw new PayPalApiError(422, `refund_${String(r.status).toLowerCase()}`);
        return { providerRefundId: r.id, status: r.status === "COMPLETED" ? ("succeeded" as const) : ("processing" as const) };
      };
      // A refund this ledger entry already created (an earlier attempt that timed out, possibly beyond PayPal's idempotency window) is found
      // by its marker on the order and returned instead of creating a second one.
      const mine = order.purchase_units?.[0]?.payments?.refunds?.find((r) => r.custom_id === marker && r.status !== "FAILED" && r.status !== "CANCELLED");
      if (mine) return asResult(mine);
      const currency = s.currency;
      const r = await call<{ id?: unknown; status?: unknown }>("POST", `/v2/payments/captures/${encodeURIComponent(s.captureId)}/refund`, {
        requestId: `refund-${input.idempotencyKey}`,
        body: { amount: { currency_code: currency, value: centsToPayPal(input.amountCents) }, custom_id: marker, note_to_payer: "Refund from Tresbizz" },
      });
      return asResult(r);
    },

    async resolveActivity({ kind, objectId }): Promise<ResolvedActivity> {
      if (!OBJECT_ID_RE.test(objectId)) return { found: false, reason: "not_found" };
      const notFound = (e: unknown) => e instanceof PayPalApiError && (e.status === 404 || e.status === 400);
      let captureId: string | null = null;
      let amount: { cents: number; currency: Currency } | null = null;
      let status = "unknown";
      let reason: string | null = null;
      let dueBy: Date | null = null;
      let licensehubRefundId: string | null = null;
      try {
        if (kind === "refund") {
          // A refund (PAYMENT.CAPTURE.REFUNDED) or a reversal (PAYMENT.CAPTURE.REVERSED, which may name the capture itself).
          let r: { id?: unknown; amount?: Amount; status?: unknown; custom_id?: unknown; links?: { rel?: unknown; href?: unknown }[]; status_details?: { reason?: unknown } } | null = null;
          try {
            r = await call("GET", `/v2/payments/refunds/${encodeURIComponent(objectId)}`);
          } catch (e) {
            if (!notFound(e)) throw e;
          }
          if (r) {
            captureId = idFromLink(linkTo(r.links, "up"), "captures");
            amount = amountOf(r.amount);
            status = plain(r.status, 40)?.toLowerCase() ?? "unknown";
            licensehubRefundId = parseRefundMarker(r.custom_id)?.refundId ?? null;
          } else {
            const c = await call<Capture & { status_details?: { reason?: unknown } }>("GET", `/v2/payments/captures/${encodeURIComponent(objectId)}`);
            captureId = typeof c.id === "string" ? c.id : null;
            amount = amountOf(c.amount);
            status = plain(c.status, 40)?.toLowerCase() ?? "unknown";
            reason = plain(c.status_details?.reason);
          }
        } else {
          const d = await call<{ dispute_id?: unknown; dispute_amount?: Amount; status?: unknown; reason?: unknown; seller_response_due_date?: unknown; disputed_transactions?: { seller_transaction_id?: unknown }[] }>("GET", `/v1/customer/disputes/${encodeURIComponent(objectId)}`);
          const tx = d.disputed_transactions?.find((t) => typeof t.seller_transaction_id === "string");
          captureId = tx ? (tx.seller_transaction_id as string) : null;
          amount = amountOf(d.dispute_amount);
          status = plain(d.status, 40)?.toLowerCase() ?? "unknown";
          reason = plain(d.reason);
          const due = typeof d.seller_response_due_date === "string" ? new Date(d.seller_response_due_date) : null;
          dueBy = due && !Number.isNaN(due.getTime()) ? due : null;
        }
      } catch (e) {
        if (notFound(e)) return { found: false, reason: "not_found" };
        throw e;
      }
      if (!amount) throw new PaymentProviderError("unknown", "malformed_response", "PayPal returned an object of an unexpected shape");
      const checkouts: Extract<ResolvedActivity, { found: true }>["checkouts"] = [];
      if (captureId && OBJECT_ID_RE.test(captureId)) {
        const c = await readCaptureOrder(captureId);
        // The "checkout" is the PayPal order; its capture plays the part Stripe's payment intent does in the provider-case matching.
        if (c.orderId && c.amount) checkouts.push({ providerPaymentId: c.orderId, amountCents: c.amount.cents, currency: c.amount.currency, paymentIntentId: captureId });
      }
      return { found: true, kind, objectId, chargeId: null, paymentIntentId: captureId && OBJECT_ID_RE.test(captureId) ? captureId : null, amountCents: amount.cents, currency: amount.currency, status, reason, dueBy, licensehubRefundId, checkouts };
    },

    async verifyWebhook({ rawBody, headers }): Promise<ProviderEvent | ProviderActivityEvent> {
      const h = (n: string) => headers[n] ?? headers[n.toUpperCase()];
      const transmissionId = h("paypal-transmission-id");
      const transmissionTime = h("paypal-transmission-time");
      const transmissionSig = h("paypal-transmission-sig");
      const certUrl = h("paypal-cert-url");
      const authAlgo = h("paypal-auth-algo");
      if (!transmissionId || !transmissionTime || !transmissionSig || !certUrl || !authAlgo) throw new WebhookVerificationError("missing PayPal transmission headers");
      if (transmissionId.length > 200 || transmissionSig.length > 2000 || authAlgo.length > 50 || certUrl.length > 500) throw new WebhookVerificationError("malformed PayPal transmission headers");
      let cert: URL;
      try {
        cert = new URL(certUrl);
      } catch {
        throw new WebhookVerificationError("malformed certificate URL");
      }
      // Defence in depth: PayPal checks the certificate itself, but a certificate that is not PayPal's is refused before asking.
      if (cert.protocol !== "https:" || !(cert.hostname === "paypal.com" || cert.hostname.endsWith(".paypal.com"))) throw new WebhookVerificationError("certificate URL is not PayPal's");
      const sent = Date.parse(transmissionTime);
      if (Number.isNaN(sent) || Math.abs(now().getTime() - sent) > TRANSMISSION_WINDOW_MS) throw new WebhookVerificationError("transmission time outside the accepted window");
      let evt: { id?: unknown; event_type?: unknown; resource_type?: unknown; resource?: Record<string, unknown> };
      try {
        evt = JSON.parse(rawBody);
      } catch {
        throw new WebhookVerificationError("body is not JSON");
      }
      if (!evt || typeof evt !== "object" || Array.isArray(evt)) throw new WebhookVerificationError("body is not a PayPal event");
      // PayPal verifies the signature over the body it SENT. Re-serialising a parsed body can change it and fail verification, so the raw
      // bytes are placed into the request verbatim (they parsed as one complete JSON value above, so nothing can break out of the field).
      const verifyBody = `{"auth_algo":${JSON.stringify(authAlgo)},"cert_url":${JSON.stringify(certUrl)},"transmission_id":${JSON.stringify(transmissionId)},"transmission_sig":${JSON.stringify(transmissionSig)},"transmission_time":${JSON.stringify(transmissionTime)},"webhook_id":${JSON.stringify(o.webhookId)},"webhook_event":${rawBody}}`;
      const verdict = await call<{ verification_status?: unknown }>("POST", "/v1/notifications/verify-webhook-signature", { rawBody: verifyBody });
      if (verdict.verification_status !== "SUCCESS") throw new WebhookVerificationError();

      // Only now is the body trusted enough to read.
      if (typeof evt.id !== "string" || typeof evt.event_type !== "string" || !OBJECT_ID_RE.test(evt.id)) throw new WebhookVerificationError("not a PayPal event");
      const id = evt.id;
      const type = evt.event_type;
      const r = (evt.resource ?? {}) as Record<string, unknown>;
      const activity = (kind: ProviderActivityEvent["type"], objectId: unknown): ProviderActivityEvent => {
        if (typeof objectId !== "string" || !OBJECT_ID_RE.test(objectId)) throw new IgnoredWebhookEvent(`${type} without a usable object id`);
        return { id, type: kind, objectId, livemode: null, providerEventType: type.slice(0, 60) };
      };

      switch (type) {
        case "CHECKOUT.ORDER.APPROVED":
        case "CHECKOUT.PAYMENT-APPROVAL.REVERSED": {
          const order = r as PayPalOrder;
          if (typeof order.id !== "string" || !ORDER_ID_RE.test(order.id)) throw new IgnoredWebhookEvent(`${type} without an order id`);
          const s = orderState(order, o.merchantId);
          if (type === "CHECKOUT.PAYMENT-APPROVAL.REVERSED") return { id, type: "payment.failed", providerPaymentId: order.id, amountCents: s.amountCents, currency: s.currency, failureCode: "approval_reversed", ...(s.paymentRef ? { paymentRef: s.paymentRef } : {}) };
          // Approved, not yet captured: the handler captures it (server to PayPal), under the same rules as the browser's onApprove.
          return { id, type: "payment.pending", approved: true, providerPaymentId: order.id, amountCents: s.amountCents, currency: s.currency, ...(s.paymentRef ? { paymentRef: s.paymentRef } : {}) };
        }
        case "PAYMENT.CAPTURE.COMPLETED":
        case "PAYMENT.CAPTURE.PENDING":
        case "PAYMENT.CAPTURE.DENIED":
        case "PAYMENT.CAPTURE.DECLINED": {
          const c = r as Capture;
          const rel = c.supplementary_data?.related_ids?.order_id;
          const orderId = typeof rel === "string" && ORDER_ID_RE.test(rel) ? rel : idFromLink(linkTo(c.links, "up"), "orders");
          const amt = amountOf(c.amount);
          if (!orderId || !amt) throw new IgnoredWebhookEvent(`${type} without an order id or amount`);
          const captureId = typeof c.id === "string" && OBJECT_ID_RE.test(c.id) ? c.id : undefined;
          const ref = parsePaymentMarker(c.custom_id);
          const common = { id, providerPaymentId: orderId, amountCents: amt.cents, currency: amt.currency, ...(ref ? { paymentRef: ref } : {}), ...(captureId ? { transactionId: captureId } : {}) };
          if (type === "PAYMENT.CAPTURE.COMPLETED") return { ...common, type: "payment.paid" };
          if (type === "PAYMENT.CAPTURE.PENDING") return { ...common, type: "payment.pending" };
          return { ...common, type: "payment.failed", failureCode: type === "PAYMENT.CAPTURE.DENIED" ? "capture_denied" : "capture_declined" };
        }
        case "PAYMENT.CAPTURE.REFUNDED":
        case "PAYMENT.REFUND.FAILED": {
          const mine = parseRefundMarker(r.custom_id);
          const amt = amountOf(r.amount as Amount);
          if (!mine) {
            // A refund Tresbizz did not make (PayPal dashboard, another integration). A failed one moved no money.
            if (type === "PAYMENT.REFUND.FAILED") throw new IgnoredWebhookEvent("a refund Tresbizz did not make failed");
            return activity("refund.activity", r.id);
          }
          if (typeof r.id !== "string" || !OBJECT_ID_RE.test(r.id) || !amt) throw new IgnoredWebhookEvent(`${type} without a usable refund`);
          if (type === "PAYMENT.REFUND.FAILED" || r.status === "FAILED" || r.status === "CANCELLED") return { id, type: "refund.failed", providerPaymentId: mine.paypalOrderId, providerRefundId: r.id, amountCents: amt.cents, currency: amt.currency, failureCode: plain(r.status, 40)?.toLowerCase() ?? "failed" };
          if (r.status === "COMPLETED") return { id, type: "refund.succeeded", providerPaymentId: mine.paypalOrderId, providerRefundId: r.id, amountCents: amt.cents, currency: amt.currency };
          throw new IgnoredWebhookEvent(`refund is ${plain(r.status, 20) ?? "in an unknown state"}`);
        }
        case "PAYMENT.CAPTURE.REVERSED":
          return activity("refund.activity", r.id);
        case "CUSTOMER.DISPUTE.CREATED":
        case "CUSTOMER.DISPUTE.UPDATED":
        case "CUSTOMER.DISPUTE.RESOLVED":
          return activity("dispute.activity", r.dispute_id);
        default:
          throw new IgnoredWebhookEvent(type.slice(0, 60));
      }
    },
  };
}

/** The webhook event types to subscribe the PayPal webhook to (docs/PAYMENTS-PAYPAL.md). */
export const PAYPAL_WEBHOOK_EVENTS = [
  "CHECKOUT.ORDER.APPROVED",
  "CHECKOUT.PAYMENT-APPROVAL.REVERSED",
  "PAYMENT.CAPTURE.COMPLETED",
  "PAYMENT.CAPTURE.PENDING",
  "PAYMENT.CAPTURE.DENIED",
  "PAYMENT.CAPTURE.DECLINED",
  "PAYMENT.CAPTURE.REFUNDED",
  "PAYMENT.CAPTURE.REVERSED",
  "PAYMENT.REFUND.FAILED",
  "CUSTOMER.DISPUTE.CREATED",
  "CUSTOMER.DISPUTE.UPDATED",
  "CUSTOMER.DISPUTE.RESOLVED",
] as const;

/** Validates LOCAL_ID-shaped ids (payment/refund ids written into custom_id). Exported for tests. */
export const isLocalId = (v: string) => LOCAL_ID_RE.test(v);
