// Stripe adapter behind PaymentProvider. Hosted Stripe Checkout: card data never touches LicenseHub, 3-D Secure is Stripe's.
// Talks to the Stripe REST API with fetch (no SDK). Active only when PAYMENT_PROVIDER=stripe with PAYMENT_SECRET_KEY (sk_...) and
// PAYMENT_WEBHOOK_SECRET (whsec_...) set; see docs/PAYMENTS-STRIPE.md for activation.
//
// Mapping:
//   providerPaymentId           = the Checkout Session id (cs_...), stable for the whole payment
//   checkout.session.completed  payment_status=paid -> payment.paid; unpaid (bank debit still running) -> payment.pending
//   checkout.session.async_payment_succeeded -> payment.paid ; async_payment_failed -> payment.failed ; expired -> payment.failed
//   refund.created / refund.updated / refund.failed (the refund carries metadata.checkout_session) -> refund.succeeded / refund.failed
//   anything else -> IgnoredWebhookEvent (answered 200 so Stripe stops retrying; nothing changes)
// Every write sends an Idempotency-Key, so a retried request can never charge or refund twice.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Currency } from "../money";
import { IgnoredWebhookEvent, PaymentProviderError, WebhookVerificationError, type CreateCheckoutInput, type PaymentProvider, type ProviderEvent, type ProviderPaymentState } from "../payment";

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
}

export function createStripeProvider(o: StripeOptions): PaymentProvider {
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

    async createCheckout(input: CreateCheckoutInput) {
      const s = await call<Session & { url: string }>(
        "POST",
        "/checkout/sessions",
        {
          mode: "payment",
          client_reference_id: input.orderId,
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_at: Math.floor(now().getTime() / 1000) + minutes * 60,
          line_items: [{ quantity: 1, price_data: { currency: input.currency.toLowerCase(), unit_amount: input.amountCents, product_data: { name: `LicenseHub order ${input.orderNumber}` } } }],
          metadata: { orderId: input.orderId, orderNumber: input.orderNumber },
          payment_intent_data: { metadata: { orderId: input.orderId, orderNumber: input.orderNumber } },
        },
        input.idempotencyKey,
      );
      return { providerPaymentId: s.id, redirectUrl: s.url };
    },

    async retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState> {
      const s = await call<Session>("GET", `/checkout/sessions/${encodeURIComponent(providerPaymentId)}`);
      const status = s.status === "complete" && s.payment_status === "paid" ? "paid" : s.status === "expired" ? "failed" : "pending";
      return { status, amountCents: s.amount_total, currency: currencyOf(s.currency) };
    },

    async refundPayment(input) {
      const s = await call<Session>("GET", `/checkout/sessions/${encodeURIComponent(input.providerPaymentId)}`);
      if (!s.payment_intent) throw new StripeApiError(409, "no_payment_intent");
      const asResult = (r: { id: string; status: string }) => ({ providerRefundId: r.id, status: r.status === "succeeded" ? ("succeeded" as const) : ("processing" as const) });
      // A refund this ledger entry already created (an earlier attempt that timed out, possibly beyond Stripe's 24-hour idempotency window)
      // is found by its LicenseHub id and returned instead of creating a second one.
      const existing = await call<{ data?: { id: string; status: string; metadata?: Record<string, string> }[] }>("GET", `/refunds?payment_intent=${encodeURIComponent(s.payment_intent)}&limit=100`);
      const mine = existing.data?.find((r) => r.metadata?.licensehub_refund_id === input.idempotencyKey && r.status !== "failed" && r.status !== "canceled");
      if (mine) return asResult(mine);
      const r = await call<{ id: string; status: string }>("POST", "/refunds", { payment_intent: s.payment_intent, amount: input.amountCents, metadata: { checkout_session: input.providerPaymentId, licensehub_refund_id: input.idempotencyKey } }, input.idempotencyKey);
      return asResult(r);
    },

    verifyWebhook({ rawBody, headers }): ProviderEvent {
      verifyStripeSignature(rawBody, headers["stripe-signature"], o.webhookSecret, Math.floor(now().getTime() / 1000));
      let evt: { id?: string; type?: string; data?: { object?: Record<string, unknown> } };
      try {
        evt = JSON.parse(rawBody);
      } catch {
        throw new WebhookVerificationError("body is not JSON");
      }
      const obj = evt.data?.object ?? {};
      if (typeof evt.id !== "string" || typeof evt.type !== "string") throw new WebhookVerificationError("not a Stripe event");
      const session = obj as unknown as Session;
      const base = () => ({ id: evt.id!, providerPaymentId: session.id, amountCents: session.amount_total, currency: currencyOf(session.currency) });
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
          if (!session) throw new IgnoredWebhookEvent("refund not made by LicenseHub");
          if (r.status === "succeeded") return { id: evt.id, type: "refund.succeeded", providerPaymentId: session, providerRefundId: r.id, amountCents: r.amount, currency: currencyOf(r.currency) };
          if (r.status === "failed" || r.status === "canceled") return { id: evt.id, type: "refund.failed", providerPaymentId: session, providerRefundId: r.id, amountCents: r.amount, currency: currencyOf(r.currency), failureCode: r.failure_reason ?? r.status };
          throw new IgnoredWebhookEvent(`refund is ${r.status}`);
        }
        default:
          throw new IgnoredWebhookEvent(evt.type);
      }
    },
  };
}
