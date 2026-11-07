// Which payment provider handles a request. A provider that was registered explicitly (registerPaymentProvider) wins; then:
//   PAYMENT_PROVIDER=stripe with PAYMENT_SECRET_KEY and PAYMENT_WEBHOOK_SECRET  -> Stripe (real money with a live key)
//   PAYMENT_PROVIDER=fake with a webhook secret, NOT in production               -> the development fake
// Anything else is the provider that refuses everything.

import { DEFAULT_PAYMENT_HOLD_MINUTES, parsePaymentHoldMinutes } from "../config";
import { getPaymentProvider, unconfiguredPaymentProvider, type PaymentProvider } from "../payment";
import { createFakePaymentProvider } from "./fake";
import { createStripeProvider } from "./stripe";

const fakeBySecret = new Map<string, PaymentProvider>();

export function resolvePaymentProvider(key: string | null, o: { env: Record<string, string | undefined>; webhookSecret: string | null }): PaymentProvider {
  const registered = getPaymentProvider(key);
  if (registered !== unconfiguredPaymentProvider) return registered;
  const secretKey = o.env.PAYMENT_SECRET_KEY?.trim();
  if (key === "stripe" && secretKey && /^(sk|rk)_(test|live)_/.test(secretKey) && o.webhookSecret) {
    // The checkout page lasts exactly as long as the key hold (validated: 30 to 120 minutes; an invalid value keeps commerce closed and
    // falls back to the default here), so a customer can never pay after their keys were released.
    return createStripeProvider({ secretKey, webhookSecret: o.webhookSecret, sessionMinutes: parsePaymentHoldMinutes(o.env.PAYMENT_HOLD_MINUTES) ?? DEFAULT_PAYMENT_HOLD_MINUTES });
  }
  if (key === "fake" && o.env.NODE_ENV !== "production" && o.webhookSecret) {
    let fake = fakeBySecret.get(o.webhookSecret);
    if (!fake) fakeBySecret.set(o.webhookSecret, (fake = createFakePaymentProvider({ webhookSecret: o.webhookSecret })));
    return fake;
  }
  return unconfiguredPaymentProvider;
}
