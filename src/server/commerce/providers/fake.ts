// A FAKE payment provider that exists only to prove the commerce architecture (order -> payment -> signed webhook ->
// fulfilment -> licence). It talks to nobody, moves no money and is refused in production (see providers/index.ts).
//
// It behaves like a real hosted provider where it matters:
//   - createCheckout is idempotent: the same idempotency key gives the same provider payment id.
//   - webhooks carry an HMAC-SHA256 signature over the RAW body, verified in constant time; anything unsigned,
//     mis-signed, malformed or unknown is rejected with WebhookVerificationError before it is parsed further.
//   - event ids are deterministic (`evt_fake_<payment>_<type>`), so a re-delivery is the same event and the
//     existing (provider, event id) ledger in processProviderEvent ignores it.
// Replay protection is therefore the ledger's job, exactly as it will be for a real provider.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Currency } from "../money";
import { WebhookVerificationError, type CreateCheckoutInput, type PaymentProvider, type ProviderEvent, type ProviderEventType, type ProviderPaymentState } from "../payment";

export const FAKE_SIGNATURE_HEADER = "x-fake-signature";
const EVENT_TYPES: readonly ProviderEventType[] = ["payment.pending", "payment.authorized", "payment.paid", "payment.failed", "payment.refunded", "refund.succeeded", "refund.failed"];

const sign = (secret: string, rawBody: string) => createHmac("sha256", secret).update(rawBody).digest("hex");

export const fakeEventId = (providerPaymentId: string, type: ProviderEventType) => `evt_fake_${providerPaymentId}_${type}`;

export interface FakePaymentProvider extends PaymentProvider {
  /** The fake only ever sends payment and refund events (never activity notifications). */
  verifyWebhook(input: { rawBody: string; headers: Readonly<Record<string, string | undefined>> }): ProviderEvent;
  /** What the "provider" would send: the raw JSON body and its signature header. Used by tests and by a developer simulating a payment. */
  signEvent(event: Omit<ProviderEvent, "id"> & { id?: string }): { rawBody: string; headers: Record<string, string> };
  /** What retrievePayment will report from now on: the stand-in for "the provider settled it while we were not looking". Tests and development only. */
  setState(providerPaymentId: string, status: ProviderPaymentState["status"]): void;
}

export function createFakePaymentProvider(opts: { webhookSecret: string }): FakePaymentProvider {
  const secret = opts.webhookSecret;
  const states = new Map<string, ProviderPaymentState>();
  return {
    key: "fake",

    async createCheckout(input: CreateCheckoutInput) {
      const providerPaymentId = `fake_pay_${createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 24)}`;
      if (!states.has(providerPaymentId)) states.set(providerPaymentId, { status: "pending", amountCents: input.amountCents, currency: input.currency });
      // A development-only hosted page (src/app/dev/fake-checkout) on the site's own origin, so the whole journey can be walked with no provider.
      let origin: string | null = null;
      try {
        origin = new URL(input.successUrl).origin;
      } catch {
        // no usable return URL: fall back to a non-navigable address
      }
      const redirectUrl = origin
        ? `${origin}/dev/fake-checkout?payment=${providerPaymentId}&order=${encodeURIComponent(input.orderNumber)}&success=${encodeURIComponent(input.successUrl)}&cancel=${encodeURIComponent(input.cancelUrl)}`
        : `fake://checkout/${providerPaymentId}?order=${encodeURIComponent(input.orderNumber)}`;
      return { providerPaymentId, redirectUrl };
    },

    async retrievePayment(providerPaymentId: string) {
      const s = states.get(providerPaymentId);
      if (!s) throw new Error("unknown fake payment");
      return s;
    },

    async refundPayment(input) {
      return { providerRefundId: `fake_refund_${createHash("sha256").update(`${input.providerPaymentId}:${input.idempotencyKey}`).digest("hex").slice(0, 24)}`, status: "processing" };
    },

    // The fake has no refunds or disputes of its own to look up.
    async resolveActivity() {
      return { found: false as const, reason: "not_found" as const };
    },

    verifyWebhook({ rawBody, headers }) {
      const given = headers[FAKE_SIGNATURE_HEADER] ?? headers[FAKE_SIGNATURE_HEADER.toUpperCase()];
      if (!given || !/^[0-9a-f]{64}$/.test(given)) throw new WebhookVerificationError("missing or malformed signature");
      const expected = sign(secret, rawBody);
      if (!timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"))) throw new WebhookVerificationError();
      // Only now is the body trusted enough to read.
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new WebhookVerificationError("body is not JSON");
      }
      const e = parsed as Partial<ProviderEvent> | null;
      if (!e || typeof e.id !== "string" || !EVENT_TYPES.includes(e.type as ProviderEventType) || typeof e.providerPaymentId !== "string" || !Number.isInteger(e.amountCents) || typeof e.currency !== "string") {
        throw new WebhookVerificationError("unrecognised event");
      }
      return {
        id: e.id,
        type: e.type as ProviderEventType,
        providerPaymentId: e.providerPaymentId,
        amountCents: e.amountCents as number,
        currency: e.currency as Currency,
        ...(typeof e.refundedCents === "number" ? { refundedCents: e.refundedCents } : {}),
        ...(typeof e.providerRefundId === "string" ? { providerRefundId: e.providerRefundId } : {}),
        ...(typeof e.failureCode === "string" ? { failureCode: e.failureCode } : {}),
      };
    },

    setState(providerPaymentId, status) {
      const s = states.get(providerPaymentId);
      if (!s) throw new Error("unknown fake payment");
      states.set(providerPaymentId, { ...s, status });
    },

    signEvent(event) {
      const full: ProviderEvent = { ...event, id: event.id ?? fakeEventId(event.providerPaymentId, event.type) };
      const rawBody = JSON.stringify(full);
      return { rawBody, headers: { "content-type": "application/json", [FAKE_SIGNATURE_HEADER]: sign(secret, rawBody) } };
    },
  };
}
