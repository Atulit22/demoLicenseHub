// What the Configuration screen may say about the deployment. Every value here is a state ("configured", "not
// configured", "disabled") or a non-secret setting (environment name, site URL). A secret's value is never read into
// the result: only whether it is present and well-formed. Pure: the environment is passed in.

import { loadConfig, parsePayPalConfig } from "../commerce/config";
import { smtpConfig } from "../mail/smtp";

export type SettingState = "configured" | "not_configured" | "invalid";

export interface ConfigReport {
  environment: string;
  siteUrl: string | null;
  commerce: {
    /** What the deployment asked for (COMMERCE_ENABLED=true). */
    requested: boolean;
    /** What is actually in effect: requested AND every requirement present. */
    enabled: boolean;
    /** Names of the requirements that are missing. Names only, never values. */
    problems: string[];
    /** Changed only by editing the deployment's environment and restarting: there is deliberately no admin control. */
    control: "environment";
  };
  database: { configured: boolean; reachable: boolean | null };
  /** stripe_live / stripe_test = the Stripe adapter is active with that kind of key; fake = development provider; not_connected otherwise. */
  payment: {
    /** The default (first offered) provider. */
    provider: string | null;
    /** Every provider offered at checkout (PAYMENT_PROVIDERS, else PAYMENT_PROVIDER), in display order. */
    providers: string[];
    /** The Stripe / development-fake adapter (PAYMENT_SECRET_KEY, PAYMENT_WEBHOOK_SECRET). */
    providerImplementation: "stripe_live" | "stripe_test" | "fake" | "not_connected";
    credentials: SettingState;
    webhookSecret: SettingState;
    /** PayPal: listed or not, and with which environment its credentials are for. Never a credential value. */
    paypal: { listed: boolean; implementation: "paypal_live" | "paypal_sandbox" | "not_connected"; problems: string[] };
  };
  tax: { rules: SettingState };
  email: { delivery: "smtp" | "not_connected" | "development_outbox" };
  encryption: { licenceKeyEncryption: SettingState };
  sessions: { secureCookies: boolean };
  /**
   * Whether anyone is emailed about provider refunds/disputes Tresbizz cannot reconcile (OPS_ALERT_EMAIL). Without it the case is still
   * recorded, the payment is still held and the Exceptions page still shows it, but nothing is sent. "Configured" says nothing about delivery:
   * mail delivery itself is `email.delivery`, and each case shows the state of its own message.
   */
  operatorAlerts: { recipients: SettingState; count: number };
}

type Env = Record<string, string | undefined>;

/** Mirrors providers/index.ts: which adapter actually answers for these settings. */
function implementation(providers: string[], secret: string | null, webhook: string | null, nodeEnv: string | undefined): ConfigReport["payment"]["providerImplementation"] {
  const provider = providers.includes("stripe") ? "stripe" : providers.includes("fake") ? "fake" : null;
  if (provider === "stripe" && secret && webhook && /^(sk|rk)_(test|live)_/.test(secret)) return /_live_/.test(secret) ? "stripe_live" : "stripe_test";
  if (provider === "fake" && webhook && nodeEnv !== "production") return "fake";
  return "not_connected";
}

export function describeConfig(env: Env, databaseReachable: boolean | null): ConfigReport {
  const c = loadConfig(env);
  const state = (present: boolean): SettingState => (present ? "configured" : "not_configured");
  let taxState: SettingState = state(c.taxRulesJson !== null);
  if (c.taxRulesJson !== null) {
    try {
      taxState = Array.isArray(JSON.parse(c.taxRulesJson)) ? "configured" : "invalid";
    } catch {
      taxState = "invalid";
    }
  }
  const rawKey = env.ENCRYPTION_KEY?.trim();
  return {
    environment: env.NODE_ENV ?? "unknown",
    siteUrl: c.siteUrl,
    commerce: { requested: env.COMMERCE_ENABLED === "true", enabled: c.enabled, problems: c.problems, control: "environment" },
    database: { configured: c.databaseConfigured, reachable: databaseReachable },
    payment: {
      provider: c.paymentProvider,
      providers: c.paymentProviders,
      providerImplementation: implementation(c.paymentProviders, c.paymentSecretKey, c.paymentWebhookSecret, env.NODE_ENV),
      credentials: c.paymentProviders.includes("stripe") && c.paymentSecretKey && !/^(sk|rk)_(test|live)_/.test(c.paymentSecretKey) ? "invalid" : state(c.paymentSecretKey !== null),
      webhookSecret: state(c.paymentWebhookSecret !== null),
      paypal: (() => {
        const pp = parsePayPalConfig(env);
        return { listed: c.paymentProviders.includes("paypal"), implementation: pp.config ? (pp.config.environment === "live" ? "paypal_live" : "paypal_sandbox") : "not_connected", problems: c.paymentProviders.includes("paypal") ? pp.problems : [] } as const;
      })(),
    },
    tax: { rules: taxState },
    email: { delivery: smtpConfig(env) ? "smtp" : env.NODE_ENV === "development" ? "development_outbox" : "not_connected" },
    encryption: { licenceKeyEncryption: rawKey ? (c.encryptionKey ? "configured" : "invalid") : "not_configured" },
    sessions: { secureCookies: c.secureCookies },
    operatorAlerts: { recipients: c.opsAlertEmailsInvalid ? "invalid" : state(c.opsAlertEmails.length > 0), count: c.opsAlertEmails.length },
  };
}
