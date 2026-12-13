// Stripe adapter behind PaymentProvider. Hosted Stripe Checkout: card data never touches Tresbizz, 3-D Secure is Stripe's.
// Talks to the Stripe REST API with fetch (no SDK). Active only when PAYMENT_PROVIDER=stripe with PAYMENT_SECRET_KEY (sk_...) and
// PAYMENT_WEBHOOK_SECRET (whsec_...) set; see docs/PAYMENTS-STRIPE.md for activation.
//
// Mapping:
//   providerPaymentId           = the Checkout Session id (cs_...), stable for the whole payment
//   checkout.session.completed  payment_status=paid -> payment.paid; unpaid (bank debit still running) -> payment.pending
//   checkout.session.async_payment_succeeded -> payment.paid ; async_payment_failed -> payment.failed ; expired -> payment.failed
//   refund.created / refund.updated / refund.failed (the refund carries metadata.checkout_session) -> refund.succeeded / refund.failed
//   refund.created / updated / failed WITHOUT that metadata (a refund made in the Dashboard or by another integration), and
//   charge.dispute.created / updated / closed / funds_withdrawn / funds_reinstated -> refund.activity / dispute.activity: only a NOTICE that a
//     provider object exists. resolveActivity then reads the object back from Stripe and finds the checkout behind it; no state is derived
//     from the event body (see repositories/providerCases.ts: detection and a refund hold, nothing is refunded, revoked or booked).
//   anything else -> IgnoredWebhookEvent (answered 200 so Stripe stops retrying; nothing changes)
// Every write sends an Idempotency-Key, so a retried request can never charge or refund twice.

import { createHmac, timingSafeEqual } from "node:crypto";
import { CHECKOUT_EXPIRY_MARGIN_S } from "../config";
import type { Currency } from "../money";
import { IgnoredWebhookEvent, PaymentProviderError, WebhookVerificationError, type CreateCheckoutInput, type PaymentProvider, type ProviderActivityEvent, type ProviderEvent, type ProviderPaymentState, type ResolvedActivity } from "../payment";

const API = "https://api.stripe.com/v1";
/** Signatures older than this are refused (replay window), as Stripe recommends. */
const TOLERANCE_S = 300;

type Fetch = typeof fetch;

export interface StripeOptions {
  secretKey: string;
  webhookSecret: string;
  /** How long the hosted page stays open, minutes (Stripe allows 30..1440). Defaults to 30. */
  sessionMinutes?: number;
  /** Per API call; defaults to STRIPE_TIMEOUT_MS. */
  timeoutMs?: number;
  fetch?: Fetch;
  now?: () => Date;
}

/** application/x-www-form-urlencoded with Stripe's bracket notation for nested objects. */
export function formEncode(obj: Record<string, unknown>, prefix = ""): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object" && !Array.isArray(v)) parts.push(formEncode(v as Record<string, unknown>, key));
    else if (Array.isArray(v)) v.forEach((item, i) => parts.push(typeof item === "object" ? formEncode(item as Record<string, unknown>, `${key}[${i}]`) : `${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`));
    else parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return parts.filter(Boolean).join("&");
}

/**
 * Stripe answered with an error. A 4xx (including 429) means Stripe did nothing ("not_done"); a 5xx means the outcome is unknown, as
 * Stripe's own guidance says, and only a retry with the same idempotency key is safe.
 */
export class StripeApiError extends PaymentProviderError {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, code: string | null) {
    super(status >= 500 ? "unknown" : "not_done", status >= 500 ? "provider_5xx" : status === 429 ? "rate_limited" : (code ?? `http_${status}`), `Stripe API error ${status}${code ? ` (${code})` : ""}`);
    this.name = "StripeApiError";
    this.status = status;
    this.code = code;
  }
}

/** Default time allowed for one Stripe API call before it is abandoned (outcome then unknown). */
export const STRIPE_TIMEOUT_MS = 20_000;

/** Checkout Sessions listed per payment intent: at most this many pages of 100 (a payment intent normally has one). More = not resolvable now. */
export const MAX_SESSION_PAGES = 5;

const OBJECT_ID_RE = /^[A-Za-z0-9_]{3,100}$/;
/** Provider text that may end up in a record or an email: short, plain characters only. */
const plain = (v: unknown, n = 60): string | null => (typeof v === "string" && v ? v.replace(/[^A-Za-z0-9_. -]/g, "").slice(0, n) || null : null);

/** Verifies a Stripe-Signature header (t=..., v1=...) over the raw body. Throws WebhookVerificationError. */
export function verifyStripeSignature(rawBody: string, header: string | undefined, secret: string, nowSeconds: number): void {
  if (!header) throw new WebhookVerificationError("missing Stripe-Signature header");
  const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !/^\d+$/.test(t) || sigs.length === 0) throw new WebhookVerificationError("malformed Stripe-Signature header");
  if (Math.abs(nowSeconds - Number(t)) > TOLERANCE_S) throw new WebhookVerificationError("signature timestamp outside the tolerance");
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex"), "utf8");
  const ok = sigs.some((s) => {
    const got = Buffer.from(s, "utf8");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  if (!ok) throw new WebhookVerificationError();
}

interface Session {
  id: string;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid" | "no_payment_required";
  amount_total: number;
  currency: string;
  payment_intent: string | null;
  metadata?: Record<string, string> | null;
}

/** Stripe verifies webhooks locally (HMAC over the raw body), so its verifyWebhook is synchronous. */
export interface StripeProvider extends PaymentProvider {
  verifyWebhook(input: { rawBody: string; headers: Readonly<Record<string, string | undefined>> }): ProviderEvent | ProviderActivityEvent;
}

export function createStripeProvider(o: StripeOptions): StripeProvider {
  const f = o.fetch ?? fetch;
  const now = o.now ?? (() => new Date());
  const minutes = Math.min(1440, Math.max(30, o.sessionMinutes ?? 30));

  async function call<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${o.secretKey}`, "Stripe-Version": "2024-06-20" };
    if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let res: Response;
    try {
      res = await f(`${API}${path}`, { method, headers, body: body ? formEncode(body) : undefined, signal: AbortSignal.timeout(o.timeoutMs ?? STRIPE_TIMEOUT_MS) });
    } catch (e) {
      // No answer: the request may or may not have reached Stripe.
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new PaymentProviderError("unknown", timedOut ? "timeout" : "network", timedOut ? "Stripe did not answer in time" : "Stripe could not be reached");
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { code?: string } } & T;
    if (!res.ok) throw new StripeApiError(res.status, data.error?.code ?? null);
    return data;
  }
  const currencyOf = (c: string) => c.toUpperCase() as Currency;

  return {
    key: "stripe",
    label: "Card",

    async createCheckout(input: CreateCheckoutInput) {
      const s = await call<Session & { url: string }>(
        "POST",
        "/checkout/sessions",
        {
          mode: "payment",
          client_reference_id: input.orderId,
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          // A small margin over the hold length: Stripe counts its 30-minute minimum from session creation (see CHECKOUT_EXPIRY_MARGIN_S).
          expires_at: Math.floor(now().getTime() / 1000) + minutes * 60 + CHECKOUT_EXPIRY_MARGIN_S,
          line_items: [{ quantity: 1, price_data: { currency: input.currency.toLowerCase(), unit_amount: input.amountCents, product_data: { name: `Tresbizz order ${input.orderNumber}` } } }],
          // paymentId is the local attempt: it comes back on every checkout.session.* webhook, so a session whose id was never stored can be matched.
          metadata: { orderId: input.orderId, orderNumber: input.orderNumber, ...(input.paymentId ? { paymentId: input.paymentId } : {}) },
          payment_intent_data: { metadata: { orderId: input.orderId, orderNumber: input.orderNumber, ...(input.paymentId ? { paymentId: input.paymentId } : {}) } },
        },
        input.idempotencyKey,
      );
      return { providerPaymentId: s.id, redirectUrl: s.url };
    },

    async retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState> {
      const s = await call<Session>("GET", `/checkout/sessions/${encodeURIComponent(providerPaymentId)}`);
      const status = s.status === "complete" && s.payment_status === "paid" ? "paid" : s.status === "expired" ? "failed" : "pending";
      return { status, amountCents: s.amount_total, currency: currencyOf(s.currency), transactionId: typeof s.payment_intent === "string" && OBJECT_ID_RE.test(s.payment_intent) ? s.payment_intent : null };
    },

    async paymentSummary(providerPaymentId: string) {
      // The session with its payment intent and latest charge expanded: the charge carries the total refunded by anyone (Dashboard included).
      const s = await call<Omit<Session, "payment_intent"> & { payment_intent: string | { id?: unknown; latest_charge?: { amount_refunded?: unknown } | string | null } | null }>("GET", `/checkout/sessions/${encodeURIComponent(providerPaymentId)}?expand[]=payment_intent.latest_charge`);
      const status = s.status === "complete" && s.payment_status === "paid" ? "paid" : s.status === "expired" ? "failed" : "pending";
      const pi = s.payment_intent;
      const piId = typeof pi === "string" ? pi : typeof pi?.id === "string" ? pi.id : null;
      const charge = typeof pi === "object" && pi && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
      const refunded = charge?.amount_refunded;
      if (status === "paid" && (typeof refunded !== "number" || !Number.isSafeInteger(refunded) || refunded < 0)) throw new PaymentProviderError("unknown", "malformed_response", "Stripe did not report the refunded amount");
      return { status, amountCents: s.amount_total, currency: currencyOf(s.currency), transactionId: piId && OBJECT_ID_RE.test(piId) ? piId : null, refundedCents: typeof refunded === "number" ? refunded : 0 } as const;
    },

    async expireCheckout(providerPaymentId: string) {
      // POST /v1/checkout/sessions/{id}/expire works only on an OPEN session; Stripe answers 400 for one already complete or expired.
      try {
        await call("POST", `/checkout/sessions/${encodeURIComponent(providerPaymentId)}/expire`, {});
        return "expired" as const;
      } catch (e) {
        if (e instanceof StripeApiError && e.status === 400) return "not_open" as const;
        throw e;
      }
    },

    async refundPayment(input) {
      const s = await call<Session>("GET", `/checkout/sessions/${encodeURIComponent(input.providerPaymentId)}`);
      if (!s.payment_intent) throw new StripeApiError(409, "no_payment_intent");
      const asResult = (r: { id: string; status: string }) => ({ providerRefundId: r.id, status: r.status === "succeeded" ? ("succeeded" as const) : ("processing" as const) });
      // A refund this ledger entry already created (an earlier attempt that timed out, possibly beyond Stripe's 24-hour idempotency window)
      // is found by its Tresbizz id and returned instead of creating a second one.
      const existing = await call<{ data?: { id: string; status: string; metadata?: Record<string, string> }[] }>("GET", `/refunds?payment_intent=${encodeURIComponent(s.payment_intent)}&limit=100`);
      const mine = existing.data?.find((r) => r.metadata?.licensehub_refund_id === input.idempotencyKey && r.status !== "failed" && r.status !== "canceled");
      if (mine) return asResult(mine);
      const r = await call<{ id: string; status: string }>("POST", "/refunds", { payment_intent: s.payment_intent, amount: input.amountCents, metadata: { checkout_session: input.providerPaymentId, licensehub_refund_id: input.idempotencyKey } }, input.idempotencyKey);
      return asResult(r);
    },

    async resolveActivity({ kind, objectId, livemode }): Promise<ResolvedActivity> {
      // The event said which mode it came from; the key says which mode this deployment talks to. They must agree (a Dashboard in the other
      // mode, or a webhook secret from the wrong endpoint, would otherwise be read with the wrong credentials).
      if (livemode !== null && livemode !== /^(sk|rk)_live_/.test(o.secretKey)) return { found: false, reason: "mode_mismatch" };
      if (!OBJECT_ID_RE.test(objectId) || !objectId.startsWith(kind === "refund" ? "re_" : "du_")) return { found: false, reason: "not_found" };
      type Obj = { id?: unknown; amount?: unknown; currency?: unknown; status?: unknown; charge?: unknown; payment_intent?: unknown; reason?: unknown; metadata?: Record<string, unknown> | null; evidence_details?: { due_by?: unknown } | null };
      let obj: Obj;
      try {
        obj = await call<Obj>("GET", `/${kind === "refund" ? "refunds" : "disputes"}/${encodeURIComponent(objectId)}`);
      } catch (e) {
        // "No such object" for THIS account and mode: not ours (for example another application on a shared Stripe account). Anything else
        // (permissions, rate limit, 5xx, timeout) is thrown, so the event is not acknowledged and Stripe retries it.
        if (e instanceof StripeApiError && e.status === 404) return { found: false, reason: "not_found" };
        throw e;
      }
      if (obj.id !== objectId || typeof obj.amount !== "number" || !Number.isSafeInteger(obj.amount) || obj.amount < 0 || typeof obj.currency !== "string" || obj.currency.length !== 3 || typeof obj.status !== "string" || !obj.status) {
        throw new PaymentProviderError("unknown", "malformed_response", "Stripe returned an object of an unexpected shape");
      }
      const chargeId = typeof obj.charge === "string" && OBJECT_ID_RE.test(obj.charge) ? obj.charge : null;
      let intent = typeof obj.payment_intent === "string" && OBJECT_ID_RE.test(obj.payment_intent) ? obj.payment_intent : null;
      if (!intent && chargeId) {
        const ch = await call<{ id?: unknown; payment_intent?: unknown }>("GET", `/charges/${encodeURIComponent(chargeId)}`);
        intent = ch.id === chargeId && typeof ch.payment_intent === "string" && OBJECT_ID_RE.test(ch.payment_intent) ? ch.payment_intent : null;
      }
      const checkouts: Extract<ResolvedActivity, { found: true }>["checkouts"] = [];
      if (intent) {
        // List Checkout Sessions filters by payment_intent and pages with starting_after / has_more (limit 1..100).
        let after: string | undefined;
        for (let page = 0; ; page++) {
          if (page >= MAX_SESSION_PAGES) throw new PaymentProviderError("unknown", "too_many_results", "Stripe lists more checkouts for this payment than can be read");
          const path: string = `/checkout/sessions?payment_intent=${encodeURIComponent(intent)}&limit=100${after ? `&starting_after=${encodeURIComponent(after)}` : ""}`;
          const list: { data?: Session[]; has_more?: boolean } = await call<{ data?: Session[]; has_more?: boolean }>("GET", path);
          const data: Session[] = Array.isArray(list.data) ? list.data : [];
          if (list.has_more && data.length === 0) throw new PaymentProviderError("unknown", "malformed_response", "Stripe reported more results but sent none");
          for (const s of data) {
            // Re-checked here: only a session that itself names this payment intent counts, whatever the list returned.
            if (typeof s.id === "string" && s.payment_intent === intent && Number.isSafeInteger(s.amount_total) && typeof s.currency === "string") checkouts.push({ providerPaymentId: s.id, amountCents: s.amount_total, currency: currencyOf(s.currency), paymentIntentId: intent });
          }
          if (!list.has_more) break;
          after = data[data.length - 1].id;
        }
      }
      const due = obj.evidence_details?.due_by;
      const marker = obj.metadata?.licensehub_refund_id;
      return {
        found: true,
        kind,
        objectId,
        chargeId,
        paymentIntentId: intent,
        amountCents: obj.amount,
        currency: currencyOf(obj.currency),
        status: plain(obj.status, 40) ?? "unknown",
        reason: plain(obj.reason),
        dueBy: typeof due === "number" && Number.isFinite(due) ? new Date(due * 1000) : null,
        licensehubRefundId: typeof marker === "string" && marker.length <= 100 ? marker : null,
        checkouts,
      };
    },

    verifyWebhook({ rawBody, headers }): ProviderEvent | ProviderActivityEvent {
      verifyStripeSignature(rawBody, headers["stripe-signature"], o.webhookSecret, Math.floor(now().getTime() / 1000));
      let evt: { id?: string; type?: string; livemode?: unknown; account?: unknown; data?: { object?: Record<string, unknown> } };
      try {
        evt = JSON.parse(rawBody);
      } catch {
        throw new WebhookVerificationError("body is not JSON");
      }
      // JSON.parse("null") and other non-objects are valid JSON: refuse them as not-an-event (400) instead of failing on the property read (500).
      if (!evt || typeof evt !== "object" || Array.isArray(evt)) throw new WebhookVerificationError("not a Stripe event");
      const obj = evt.data?.object ?? {};
      if (typeof evt.id !== "string" || typeof evt.type !== "string") throw new WebhookVerificationError("not a Stripe event");
      const session = obj as unknown as Session;
      // Tresbizz wrote this metadata when it created the session (authenticated API call); it is read only after the signature verified.
      const md = session.metadata;
      const paymentRef = typeof md?.paymentId === "string" && typeof md.orderId === "string" && md.paymentId && md.orderId ? { paymentId: md.paymentId, orderId: md.orderId } : undefined;
      // A notice that a refund or dispute exists. Its body is not used for anything but the object's id.
      const activity = (type: ProviderActivityEvent["type"], objectId: unknown): ProviderActivityEvent => {
        if (typeof evt.account === "string") throw new IgnoredWebhookEvent("event belongs to a connected account");
        if (typeof objectId !== "string" || !OBJECT_ID_RE.test(objectId)) throw new IgnoredWebhookEvent(`${evt.type} without a usable object id`);
        return { id: evt.id!, type, objectId, livemode: typeof evt.livemode === "boolean" ? evt.livemode : null, providerEventType: evt.type!.slice(0, 60) };
      };
      const base = () => ({ id: evt.id!, providerPaymentId: session.id, amountCents: session.amount_total, currency: currencyOf(session.currency), ...(paymentRef ? { paymentRef } : {}), ...(typeof session.payment_intent === "string" && OBJECT_ID_RE.test(session.payment_intent) ? { transactionId: session.payment_intent } : {}) });
      switch (evt.type) {
        case "checkout.session.completed":
          return { ...base(), type: session.payment_status === "paid" ? "payment.paid" : "payment.pending" };
        case "checkout.session.async_payment_succeeded":
          return { ...base(), type: "payment.paid" };
        case "checkout.session.async_payment_failed":
          return { ...base(), type: "payment.failed", failureCode: "async_payment_failed" };
        case "checkout.session.expired":
          return { ...base(), type: "payment.failed", failureCode: "expired" };
        case "refund.created":
        case "refund.updated":
        case "refund.failed": {
          const r = obj as { id: string; amount: number; currency: string; status: string; metadata?: Record<string, string>; failure_reason?: string };
          const session = r.metadata?.checkout_session;
          if (!session) return activity("refund.activity", r.id);
          if (r.status === "succeeded") return { id: evt.id, type: "refund.succeeded", providerPaymentId: session, providerRefundId: r.id, amountCents: r.amount, currency: currencyOf(r.currency) };
          if (r.status === "failed" || r.status === "canceled") return { id: evt.id, type: "refund.failed", providerPaymentId: session, providerRefundId: r.id, amountCents: r.amount, currency: currencyOf(r.currency), failureCode: r.failure_reason ?? r.status };
          throw new IgnoredWebhookEvent(`refund is ${r.status}`);
        }
        case "charge.dispute.created":
        case "charge.dispute.updated":
        case "charge.dispute.closed":
        case "charge.dispute.funds_withdrawn":
        case "charge.dispute.funds_reinstated":
          return activity("dispute.activity", (obj as { id?: unknown }).id);
        default:
          throw new IgnoredWebhookEvent(evt.type);
      }
    },
  };
}
