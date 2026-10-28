// Environment configuration, read in one place. Fail closed: commerce is enabled only when
// COMMERCE_ENABLED=true AND everything it needs is present and well-formed. Otherwise it stays off and
// `problems` says what is missing (names only; secret values are never put in messages or logs).

export interface CommerceConfig {
  enabled: boolean;
  /** Why commerce is off despite being requested. Empty when disabled on purpose or enabled. */
  problems: string[];
  siteUrl: string | null;
  databaseConfigured: boolean;
  paymentProvider: string | null;
  paymentSecretKey: string | null;
  paymentWebhookSecret: string | null;
  /** 32 bytes, base64. Encrypts licence keys at rest. */
  encryptionKey: Buffer | null;
  taxRulesJson: string | null;
  /** Session cookies are Secure (and __Host- prefixed) when the site is served over https, and always in production. */
  secureCookies: boolean;
}

type Env = Record<string, string | undefined>;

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

  const requested = env.COMMERCE_ENABLED === "true";
  const problems: string[] = [];
  if (requested) {
    if (!databaseConfigured) problems.push("DATABASE_URL is not set");
    if (!siteUrl) problems.push("NEXT_PUBLIC_SITE_URL is not set");
    if (!paymentProvider) problems.push("PAYMENT_PROVIDER is not set");
    if (!paymentSecretKey) problems.push("PAYMENT_SECRET_KEY is not set");
    if (!paymentWebhookSecret) problems.push("PAYMENT_WEBHOOK_SECRET is not set");
    if (!encryptionKey) problems.push("ENCRYPTION_KEY must be 32 bytes, base64-encoded");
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
    encryptionKey,
    taxRulesJson,
    secureCookies,
  };
}
