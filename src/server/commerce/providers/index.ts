// Which payment provider handles a request. A provider that was registered explicitly (registerPaymentProvider) wins;
// otherwise the built-in FAKE provider is available ONLY outside production and only when PAYMENT_PROVIDER=fake with
// a webhook secret. In production, and for any other key, the answer is the provider that refuses everything.

import { getPaymentProvider, unconfiguredPaymentProvider, type PaymentProvider } from "../payment";
import { createFakePaymentProvider } from "./fake";

const fakeBySecret = new Map<string, PaymentProvider>();

export function resolvePaymentProvider(key: string | null, o: { env: Record<string, string | undefined>; webhookSecret: string | null }): PaymentProvider {
  const registered = getPaymentProvider(key);
  if (registered !== unconfiguredPaymentProvider) return registered;
  if (key === "fake" && o.env.NODE_ENV !== "production" && o.webhookSecret) {
    let fake = fakeBySecret.get(o.webhookSecret);
    if (!fake) fakeBySecret.set(o.webhookSecret, (fake = createFakePaymentProvider({ webhookSecret: o.webhookSecret })));
    return fake;
  }
  return unconfiguredPaymentProvider;
}
