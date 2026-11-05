// Environment configuration, read in one place. Fail closed: commerce is enabled only when
// COMMERCE_ENABLED=true AND everything it needs is present and well-formed. Otherwise it stays off and
// `problems` says what is missing (names only; secret values are never put in messages or logs).

import { parseRevealedKeyPolicy, type RevealedKeyPolicy } from "./refund";

export interface CommerceConfig {
  enabled: boolean;
  /** Why commerce is off despite being requested. Empty when disabled on purpose or enabled. */
  problems: string[];
  siteUrl: string | null;
  databaseConfigured: boolean;
  paymentProvider: string | null;
  paymentSecretKey: string | null;
  paymentWebhookSecret: string | null;
  /** How long starting a payment holds the order's licence keys (ms). PAYMENT_HOLD_MINUTES: whole minutes, 5 to 120, default 30. */
  paymentHoldMs: number;
  /** 32 bytes, base64. Encrypts licence keys at rest. */
  encryptionKey: Buffer | null;
  taxRulesJson: string | null;
  /** Session cookies are Secure (and __Host- prefixed) when the site is served over https, and always in production. */
  secureCookies: boolean;
  /** Administrators must have two-step verification on to use the console. ADMIN_MFA_REQUIRED=true|false; unset = required in production. */
  adminMfaRequired: boolean;
  /** Fraud limits (C6), in cents. null = no limit. FRAUD_FIRST_ORDER_CAP_CENTS / FRAUD_DAILY_SPEND_CAP_CENTS: whole positive numbers. The amounts are a business decision; none is built in. */
  fraudFirstOrderCapCents: number | null;
  fraudDailySpendCapCents: number | null;
  /** Refund of a licence key the customer was already shown. REFUND_REVEALED_KEYS=allow enables it (with an explicit acknowledgement); anything else, or unset, is "deny". A business decision: see docs/REFUNDS.md. */
  refundRevealedKeys: RevealedKeyPolicy;
}

type Env = Record<string, string | undefined>;

export const DEFAULT_PAYMENT_HOLD_MINUTES = 30;
const MIN_PAYMENT_HOLD_MINUTES = 5;
const MAX_PAYMENT_HOLD_MINUTES = 120;

const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

export function loadConfig(env: Env = process.env): CommerceConfig {
  const siteUrl = clean(env.NEXT_PUBLIC_SITE_URL);
  const paymentProvider = clean(env.PAYMENT_PROVIDER);
  const paymentSecretKey = clean(env.PAYMENT_SECRET_KEY);
  const paymentWebhookSecret = clean(env.PAYMENT_WEBHOOK_SECRET);
  const taxRulesJson = clean(env.TAX_RULES_JSON);
  const rawKey = clean(env.ENCRYPTION_KEY);
  const key = rawKey ? Buffer.from(rawKey, "base64") : null;
  const encryptionKey = key && key.length === 32 ? key : null;
  const databaseConfigured = clean(env.DATABASE_URL) !== null;

  const secureCookies = env.NODE_ENV === "production" || (siteUrl?.toLowerCase().startsWith("https://") ?? false);

  const rawHold = clean(env.PAYMENT_HOLD_MINUTES);
  const holdMinutes = rawHold === null ? DEFAULT_PAYMENT_HOLD_MINUTES : /^\d{1,3}$/.test(rawHold) ? Number(rawHold) : NaN;
  const holdValid = holdMinutes >= MIN_PAYMENT_HOLD_MINUTES && holdMinutes <= MAX_PAYMENT_HOLD_MINUTES;

  const cap = (raw: string | undefined) => {
    const v = clean(raw);
    if (v === null) return { value: null, bad: false };
    return /^\d{1,9}$/.test(v) && Number(v) > 0 ? { value: Number(v), bad: false } : { value: null, bad: true };
  };
  const firstCap = cap(env.FRAUD_FIRST_ORDER_CAP_CENTS);
  const dailyCap = cap(env.FRAUD_DAILY_SPEND_CAP_CENTS);

  const adminMfaRequired = env.ADMIN_MFA_REQUIRED === "true" ? true : env.ADMIN_MFA_REQUIRED === "false" ? false : env.NODE_ENV === "production";

  const requested = env.COMMERCE_ENABLED === "true";
  const problems: string[] = [];
  if (requested) {
    if (!databaseConfigured) problems.push("DATABASE_URL is not set");
    if (!siteUrl) problems.push("NEXT_PUBLIC_SITE_URL is not set");
    if (!paymentProvider) problems.push("PAYMENT_PROVIDER is not set");
    if (!paymentSecretKey) problems.push("PAYMENT_SECRET_KEY is not set");
    if (!paymentWebhookSecret) problems.push("PAYMENT_WEBHOOK_SECRET is not set");
    if (!encryptionKey) problems.push("ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    if (!holdValid) problems.push(`PAYMENT_HOLD_MINUTES must be a whole number from ${MIN_PAYMENT_HOLD_MINUTES} to ${MAX_PAYMENT_HOLD_MINUTES}`);
    if (firstCap.bad) problems.push("FRAUD_FIRST_ORDER_CAP_CENTS must be a whole number of cents greater than zero");
    if (dailyCap.bad) problems.push("FRAUD_DAILY_SPEND_CAP_CENTS must be a whole number of cents greater than zero");
    if (!taxRulesJson) problems.push("TAX_RULES_JSON is not set (LicenseHub's tax rules have not been supplied)");
  }
  return {
    enabled: requested && problems.length === 0,
    problems,
    siteUrl,
    databaseConfigured,
    paymentProvider,
    paymentSecretKey,
    paymentWebhookSecret,
    paymentHoldMs: (holdValid ? holdMinutes : DEFAULT_PAYMENT_HOLD_MINUTES) * 60_000,
    encryptionKey,
    taxRulesJson,
    secureCookies,
    adminMfaRequired,
    fraudFirstOrderCapCents: firstCap.value,
    fraudDailySpendCapCents: dailyCap.value,
    refundRevealedKeys: parseRevealedKeyPolicy(env.REFUND_REVEALED_KEYS),
  };
}
