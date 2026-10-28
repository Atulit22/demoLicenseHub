// What the Configuration screen may say about the deployment. Every value here is a state ("configured", "not
// configured", "disabled") or a non-secret setting (environment name, site URL). A secret's value is never read into
// the result: only whether it is present and well-formed. Pure: the environment is passed in.

import { loadConfig } from "../commerce/config";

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
  payment: { provider: string | null; providerImplementation: "not_connected"; credentials: SettingState; webhookSecret: SettingState };
  tax: { rules: SettingState };
  email: { delivery: "not_connected" | "development_outbox" };
  encryption: { licenceKeyEncryption: SettingState };
  sessions: { secureCookies: boolean };
}

type Env = Record<string, string | undefined>;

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
    // No payment provider implementation ships in this build (registerPaymentProvider has no caller), so the
    // provider is "not connected" whatever the variables say; the variables are reported separately.
    payment: { provider: c.paymentProvider, providerImplementation: "not_connected", credentials: state(c.paymentSecretKey !== null), webhookSecret: state(c.paymentWebhookSecret !== null) },
    tax: { rules: taxState },
    email: { delivery: env.NODE_ENV === "development" ? "development_outbox" : "not_connected" },
    encryption: { licenceKeyEncryption: rawKey ? (c.encryptionKey ? "configured" : "invalid") : "not_configured" },
    sessions: { secureCookies: c.secureCookies },
  };
}
