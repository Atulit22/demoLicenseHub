// Which payment provider handles a request. A provider that was registered explicitly (registerPaymentProvider) wins; then:
//   "stripe" with PAYMENT_SECRET_KEY and PAYMENT_WEBHOOK_SECRET                                 -> Stripe (real money with a live key)
//   "paypal" with PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID, PAYPAL_ENVIRONMENT -> PayPal (real money when "live")
//   "fake" with a webhook secret, NOT in production                                             -> the development fake
// Anything else is the provider that refuses everything.
//
// Several providers can be on at once (PAYMENT_PROVIDERS=stripe,paypal). Two rules keep them apart:
//   - a NEW payment uses the provider the customer chose, and only one listed in PAYMENT_PROVIDERS (checkoutProvider);
//   - anything about an EXISTING payment (capture, refund, settling, closing a checkout) uses the provider recorded ON that payment
//     (providerForPayment), never "the current default". Checkout, orders, inventory and the refund ledger are the same for every provider.

import { DEFAULT_PAYMENT_HOLD_MINUTES, parsePaymentHoldMinutes, parsePayPalConfig, parsePaymentProviders, type CommerceConfig } from "../config";
import { getPaymentProvider, unconfiguredPaymentProvider, type PaymentProvider } from "../payment";
import { createFakePaymentProvider } from "./fake";
import { createPayPalProvider } from "./paypal";
import { createStripeProvider } from "./stripe";

const fakeBySecret = new Map<string, PaymentProvider>();
// One PayPal provider per credential set, so its OAuth token is reused between requests in the same process.
const paypalByKey = new Map<string, PaymentProvider>();

export function resolvePaymentProvider(key: string | null, o: { env: Record<string, string | undefined>; webhookSecret: string | null }): PaymentProvider {
  const registered = getPaymentProvider(key);
  if (registered !== unconfiguredPaymentProvider) return registered;
  const secretKey = o.env.PAYMENT_SECRET_KEY?.trim();
  if (key === "stripe" && secretKey && /^(sk|rk)_(test|live)_/.test(secretKey) && o.webhookSecret) {
    // The checkout page lasts exactly as long as the key hold (validated: 30 to 120 minutes; an invalid value keeps commerce closed and
    // falls back to the default here), so a customer can never pay after their keys were released.
    return createStripeProvider({ secretKey, webhookSecret: o.webhookSecret, sessionMinutes: parsePaymentHoldMinutes(o.env.PAYMENT_HOLD_MINUTES) ?? DEFAULT_PAYMENT_HOLD_MINUTES });
  }
  if (key === "paypal") {
    const pp = parsePayPalConfig(o.env).config;
    if (!pp) return unconfiguredPaymentProvider;
    const cacheKey = `${pp.environment}:${pp.clientId}:${pp.webhookId}:${pp.clientSecret.length}:${pp.clientSecret.slice(-6)}:${pp.merchantId ?? ""}`;
    let p = paypalByKey.get(cacheKey);
    if (!p) paypalByKey.set(cacheKey, (p = createPayPalProvider({ ...pp, brandName: o.env.PAYPAL_BRAND_NAME?.trim() || undefined })));
    return p;
  }
  if (key === "fake" && o.env.NODE_ENV !== "production" && o.webhookSecret) {
    let fake = fakeBySecret.get(o.webhookSecret);
    if (!fake) fakeBySecret.set(o.webhookSecret, (fake = createFakePaymentProvider({ webhookSecret: o.webhookSecret })));
    return fake;
  }
  return unconfiguredPaymentProvider;
}

type ConfigLike = Pick<CommerceConfig, "paymentProviders" | "paymentWebhookSecret">;

/** The providers offered at checkout right now: listed in PAYMENT_PROVIDERS AND fully configured. In display order. */
export function checkoutProviders(config: ConfigLike, env: Record<string, string | undefined>): PaymentProvider[] {
  return config.paymentProviders.map((k) => resolvePaymentProvider(k, { env, webhookSecret: config.paymentWebhookSecret })).filter((p) => p !== unconfiguredPaymentProvider);
}

/**
 * The provider for a NEW payment: the customer's choice when it is one of the offered providers, else (no choice made) the first offered
 * one. A choice of a provider that is not offered is refused (unconfigured), never silently replaced by another.
 */
export function checkoutProvider(config: ConfigLike, env: Record<string, string | undefined>, choice: string | null | undefined): PaymentProvider {
  const offered = checkoutProviders(config, env);
  if (choice === null || choice === undefined) return offered[0] ?? unconfiguredPaymentProvider;
  return offered.find((p) => p.key === choice) ?? unconfiguredPaymentProvider;
}

/**
 * The provider for an EXISTING payment: the one recorded on it, if this deployment still has its credentials. A payment made with PayPal is
 * refunded, captured and settled through PayPal even when PayPal is no longer offered for new checkouts (credentials kept, name removed
 * from PAYMENT_PROVIDERS). Returns the refusing provider when its credentials are gone: callers then record "provider_not_configured".
 */
export function providerForPayment(paymentProvider: string, config: Pick<CommerceConfig, "paymentWebhookSecret" | "paymentProviders">, env: Record<string, string | undefined>): PaymentProvider {
  // The fake needs no credentials, so "credentials still present" proves nothing for it: it answers only while explicitly listed, or a
  // refund of a fake payment would "succeed" with no provider configured at all.
  if (paymentProvider === "fake" && !config.paymentProviders.includes("fake")) return unconfiguredPaymentProvider;
  return resolvePaymentProvider(paymentProvider, { env, webhookSecret: config.paymentWebhookSecret });
}

/** For the webhook route: a provider's webhooks are accepted while it is listed (offered) or still holds credentials for its old payments. */
export function webhookProvider(key: string, config: ConfigLike & { enabled: boolean }, env: Record<string, string | undefined>): PaymentProvider {
  if (!config.enabled || !/^[a-z]{2,20}$/.test(key)) return unconfiguredPaymentProvider;
  // The fake answers only when it is explicitly listed (it must never sit next to a real provider unannounced).
  if (key === "fake" && !config.paymentProviders.includes("fake")) return unconfiguredPaymentProvider;
  if (!config.paymentProviders.includes(key) && !parsePaymentProviders({ PAYMENT_PROVIDERS: env.PAYMENT_PROVIDERS_RETIRED }).includes(key)) return unconfiguredPaymentProvider;
  return resolvePaymentProvider(key, { env, webhookSecret: config.paymentWebhookSecret });
}
