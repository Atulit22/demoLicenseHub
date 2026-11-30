// Environment configuration, read in one place. Fail closed: commerce is enabled only when
// COMMERCE_ENABLED=true AND everything it needs is present and well-formed. Otherwise it stays off and
// `problems` says what is missing (names only; secret values are never put in messages or logs).

import { log } from "../logger";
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
  /** Administrators must have two-step verification on to use the console. ALWAYS true in production; elsewhere ADMIN_MFA_REQUIRED=true turns it on (unset or false = optional). */
  adminMfaRequired: boolean;
  /** Production with ADMIN_MFA_REQUIRED=false: the setting was refused and MFA stays required (logged once; `deploy:check-env` also fails it). */
  adminMfaOverrideIgnored: boolean;
  /** Fraud limits (C6), in cents. null = no limit. FRAUD_FIRST_ORDER_CAP_CENTS / FRAUD_DAILY_SPEND_CAP_CENTS: whole positive numbers. The amounts are a business decision; none is built in. */
  fraudFirstOrderCapCents: number | null;
  fraudDailySpendCapCents: number | null;
  /** Refund of a licence key the customer was already shown. REFUND_REVEALED_KEYS=allow enables it (with an explicit acknowledgement); anything else, or unset, is "deny". A business decision: see docs/REFUNDS.md. */
  refundRevealedKeys: RevealedKeyPolicy;
  /** Who is emailed when the payment provider reports a refund or dispute Tresbizz cannot reconcile. OPS_ALERT_EMAIL: up to 5 addresses, comma separated. Empty = nobody is emailed (the case and the refund hold still exist). */
  opsAlertEmails: string[];
  /** OPS_ALERT_EMAIL contained something that is not an email address (that entry is ignored). */
  opsAlertEmailsInvalid: boolean;
}

type Env = Record<string, string | undefined>;

const EMAIL_RE = /^[^\s@,;<>"]{1,64}@[^\s@,;<>"]{1,185}\.[^\s@,;<>"]{2,24}$/;
export const MAX_OPS_ALERT_EMAILS = 5;

/** OPS_ALERT_EMAIL -> the addresses to use (lower case, de-duplicated, at most MAX_OPS_ALERT_EMAILS) and whether any entry was refused. */
export function parseOpsAlertEmails(raw: string | undefined): { emails: string[]; invalid: boolean } {
  const parts = (raw ?? "").split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  const valid = parts.filter((p) => EMAIL_RE.test(p));
  const good = [...new Set(valid)]; // a repeated address is harmless, not invalid
  return { emails: good.slice(0, MAX_OPS_ALERT_EMAILS), invalid: valid.length !== parts.length || good.length > MAX_OPS_ALERT_EMAILS };
}

export const DEFAULT_PAYMENT_HOLD_MINUTES = 30;
/**
 * 30 at the least: a hosted checkout page (Stripe's lasts 30 minutes at minimum) must never outlive the hold on the keys, or a customer
 * could pay after their keys went back to stock (the payment would then be refunded as a late capture).
 */
export const MIN_PAYMENT_HOLD_MINUTES = 30;
export const MAX_PAYMENT_HOLD_MINUTES = 120;

/**
 * Stripe measures its 30-minute minimum for a Checkout Session's expires_at from the moment IT creates the session. A timestamp of exactly
 * "now + 30 minutes" computed here a moment before the request (plus any clock skew) can land just under that minimum and be refused, which
 * would make every checkout fail at the default hold. So the hosted page is asked to stay open this much longer than PAYMENT_HOLD_MINUTES.
 */
export const CHECKOUT_EXPIRY_MARGIN_S = 60;
/**
 * Starting a payment holds the keys for PAYMENT_HOLD_MINUTES plus this. It is larger than CHECKOUT_EXPIRY_MARGIN_S, so the key hold still
 * outlives the checkout page (no payment can arrive after the keys went back to stock). Well inside settleStalePayments' grace period.
 */
export const PAYMENT_HOLD_MARGIN_MS = 3 * 60_000;

const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

/** PAYMENT_HOLD_MINUTES: the default when unset, the number when it is a whole number within bounds, otherwise null (invalid). */
export function parsePaymentHoldMinutes(raw: string | undefined): number | null {
  const v = clean(raw);
  if (v === null) return DEFAULT_PAYMENT_HOLD_MINUTES;
  if (!/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= MIN_PAYMENT_HOLD_MINUTES && n <= MAX_PAYMENT_HOLD_MINUTES ? n : null;
}

// Problems already reported to the log by this process, so an invalid production configuration is logged once, not on every request.
const reportedProblems = new Set<string>();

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

  const holdMinutes = parsePaymentHoldMinutes(env.PAYMENT_HOLD_MINUTES);
  const holdValid = holdMinutes !== null;

  const cap = (raw: string | undefined) => {
    const v = clean(raw);
    if (v === null) return { value: null, bad: false };
    return /^\d{1,9}$/.test(v) && Number(v) > 0 ? { value: Number(v), bad: false } : { value: null, bad: true };
  };
  const firstCap = cap(env.FRAUD_FIRST_ORDER_CAP_CENTS);
  const dailyCap = cap(env.FRAUD_DAILY_SPEND_CAP_CENTS);

  // Production FAILS CLOSED: two-step verification is mandatory whatever ADMIN_MFA_REQUIRED says, so a mistaken or malicious "false" in a
  // deployment's settings cannot silently open the console to password-only sign-in. Outside production the switch still works, so
  // development, tests and the browser suites can run without an authenticator (and MFA can be forced on with "true" to test enrolment).
  const production = env.NODE_ENV === "production";
  const adminMfaOverrideIgnored = production && env.ADMIN_MFA_REQUIRED === "false";
  const adminMfaRequired = production || env.ADMIN_MFA_REQUIRED === "true";
  if (adminMfaOverrideIgnored && env.NEXT_PHASE !== "phase-production-build" && !reportedProblems.has("ADMIN_MFA_REQUIRED")) {
    reportedProblems.add("ADMIN_MFA_REQUIRED");
    log("error", "config.admin_mfa_override_ignored", { variable: "ADMIN_MFA_REQUIRED", effect: "ADMIN_MFA_REQUIRED=false is ignored in production: administrators must still use two-step verification. Remove the variable." });
  }

  const alerts = parseOpsAlertEmails(env.OPS_ALERT_EMAIL);
  const requested = env.COMMERCE_ENABLED === "true";
  const problems: string[] = [];
  if (requested) {
    if (!databaseConfigured) problems.push("DATABASE_URL is not set");
    if (!siteUrl) problems.push("NEXT_PUBLIC_SITE_URL is not set");
    if (!paymentProvider) problems.push("PAYMENT_PROVIDER is not set");
    if (!paymentSecretKey) problems.push("PAYMENT_SECRET_KEY is not set");
    if (!paymentWebhookSecret) problems.push("PAYMENT_WEBHOOK_SECRET is not set");
    if (!encryptionKey) problems.push("ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    if (!holdValid) problems.push(`PAYMENT_HOLD_MINUTES must be a whole number from ${MIN_PAYMENT_HOLD_MINUTES} to ${MAX_PAYMENT_HOLD_MINUTES} (minutes; at least as long as the payment provider's checkout page stays open)`);
    if (firstCap.bad) problems.push("FRAUD_FIRST_ORDER_CAP_CENTS must be a whole number of cents greater than zero");
    if (dailyCap.bad) problems.push("FRAUD_DAILY_SPEND_CAP_CENTS must be a whole number of cents greater than zero");
    if (!taxRulesJson) problems.push("TAX_RULES_JSON is not set (Tresbizz's tax rules have not been supplied)");
  }
  // Production asked for ordering but the configuration is invalid: ordering stays closed (fail closed) and the reason is logged as an
  // error once per process, besides being listed in Admin > Configuration. Only variable names appear, never values.
  // (Not during `next build`, which prerenders pages with NODE_ENV=production but serves nobody.)
  if (requested && problems.length && env.NODE_ENV === "production" && env.NEXT_PHASE !== "phase-production-build") {
    const fresh = problems.filter((p) => !reportedProblems.has(p));
    if (fresh.length) {
      fresh.forEach((p) => reportedProblems.add(p));
      log("error", "config.commerce_invalid", { problems: fresh, effect: "COMMERCE_ENABLED=true was refused; ordering stays closed until this is fixed" });
    }
  }
  return {
    enabled: requested && problems.length === 0,
    problems,
    siteUrl,
    databaseConfigured,
    paymentProvider,
    paymentSecretKey,
    paymentWebhookSecret,
    paymentHoldMs: (holdMinutes ?? DEFAULT_PAYMENT_HOLD_MINUTES) * 60_000,
    encryptionKey,
    taxRulesJson,
    secureCookies,
    adminMfaRequired,
    adminMfaOverrideIgnored,
    fraudFirstOrderCapCents: firstCap.value,
    fraudDailySpendCapCents: dailyCap.value,
    refundRevealedKeys: parseRevealedKeyPolicy(env.REFUND_REVEALED_KEYS),
    opsAlertEmails: alerts.emails,
    opsAlertEmailsInvalid: alerts.invalid,
  };
}
