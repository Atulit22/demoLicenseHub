// "What is still missing before ordering can be opened?" as a list an administrator can read. Pure: it only looks at states that already exist
// (the configuration report, the business settings, whether the approved legal texts were supplied) and invents nothing: it never supplies a
// company detail, legal wording, tax rate or credential, it only says which of them is absent. A check marked `required` must be ready before
// real orders are taken; the others are advice. This list does NOT switch anything on or off: COMMERCE_ENABLED stays a deployment decision, and the
// application enforces only the requirements in commerce/config.ts.

import type { ConfigReport } from "./config";

export type ReadinessState = "ready" | "missing" | "attention";

export interface ReadinessItem {
  id: string;
  label: string;
  state: ReadinessState;
  /** What is the matter, in plain words. Never a value. */
  detail: string;
  /** Where it is fixed: a screen, a file or a deployment setting. */
  where: string;
  required: boolean;
}

export interface ReadinessReport {
  items: ReadinessItem[];
  /** Required checks that are not ready. */
  requiredOpen: number;
  /** Every required check is ready (advice may still be open). This is information, not permission. */
  requiredReady: boolean;
}

export interface ReadinessInput {
  config: ConfigReport;
  /** Business settings still empty (Admin > Settings), from business.missingSellerDetails. */
  sellerMissing: readonly string[];
  /** lib/legal.ts legalTextsApproved(): the approved terms of sale and withdrawal notice were supplied. */
  legalApproved: boolean;
  /** JOBS_SECRET of 32+ characters is set, so a scheduler can call the job endpoint. */
  schedulerConfigured: boolean;
}

export function launchReadiness(i: ReadinessInput): ReadinessReport {
  const c = i.config;
  const items: ReadinessItem[] = [];
  const add = (id: string, label: string, state: ReadinessState, detail: string, where: string, required = true) => items.push({ id, label, state, detail, where, required });

  add("database", "Database", c.database.configured && c.database.reachable ? "ready" : "missing", c.database.configured ? (c.database.reachable ? "Reachable." : "Configured but not reachable.") : "DATABASE_URL is not set.", "Deployment environment");
  add("site_url", "Public site address over HTTPS", c.siteUrl && c.sessions.secureCookies ? "ready" : c.siteUrl ? "attention" : "missing", c.siteUrl ? (c.sessions.secureCookies ? "Set, and cookies are secure." : "Set, but session cookies are not marked secure (not HTTPS).") : "NEXT_PUBLIC_SITE_URL is not set.", "Deployment environment");

  const impl = c.payment.providerImplementation;
  add(
    "payment_provider",
    "Payment provider",
    impl === "stripe_live" ? "ready" : impl === "stripe_test" || impl === "fake" ? "attention" : "missing",
    impl === "stripe_live" ? "Stripe with live keys." : impl === "stripe_test" ? "Stripe in TEST mode: no real money moves. Switch to live keys only after the test-mode checklist (docs/PAYMENTS-STRIPE.md)." : impl === "fake" ? "The development fake is active: no money moves." : c.payment.credentials === "invalid" ? "The API key is not a Stripe secret key." : "No payment provider is connected.",
    "Deployment environment (PAYMENT_PROVIDER, PAYMENT_SECRET_KEY)",
  );
  if (c.payment.paypal.listed) {
    const pp = c.payment.paypal.implementation;
    add(
      "paypal",
      "PayPal",
      pp === "paypal_live" ? "ready" : pp === "paypal_sandbox" ? "attention" : "missing",
      pp === "paypal_live" ? "PayPal with LIVE credentials." : pp === "paypal_sandbox" ? "PayPal SANDBOX: no real money moves. Switch to live credentials only after the sandbox checklist (docs/PAYMENTS-PAYPAL.md)." : `PayPal is offered but not usable: ${c.payment.paypal.problems.join("; ") || "credentials missing"}.`,
      "Deployment environment (PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID, PAYPAL_ENVIRONMENT)",
    );
  }
  add("payment_webhook", "Payment webhook secret", c.payment.webhookSecret === "configured" ? "ready" : "missing", c.payment.webhookSecret === "configured" ? "Set." : "PAYMENT_WEBHOOK_SECRET is not set, so payment confirmations cannot be verified.", "Deployment environment");
  add("encryption", "Licence key encryption", c.encryption.licenceKeyEncryption === "configured" ? "ready" : "missing", c.encryption.licenceKeyEncryption === "configured" ? "A valid ENCRYPTION_KEY is set." : c.encryption.licenceKeyEncryption === "invalid" ? "ENCRYPTION_KEY is set but is not 32 bytes in base64." : "ENCRYPTION_KEY is not set: keys cannot be stored or shown.", "Deployment environment");
  add("tax_rules", "Tax rules", c.tax.rules === "configured" ? "ready" : "missing", c.tax.rules === "configured" ? "A rule list is present. This check cannot tell whether the rates are right: the owner or an accountant must confirm them." : c.tax.rules === "invalid" ? "TAX_RULES_JSON is not a valid list." : "TAX_RULES_JSON is not set: the owner has not supplied the tax rules.", "Deployment environment (TAX_RULES_JSON)");
  add("seller_details", "Seller details (invoices, footer, emails)", i.sellerMissing.length === 0 ? "ready" : "missing", i.sellerMissing.length === 0 ? "Legal name, address and support email are set." : `Not set yet: ${i.sellerMissing.join(", ")}.`, "Admin > Settings");
  add("legal_texts", "Approved terms of sale and withdrawal notice", i.legalApproved ? "ready" : "missing", i.legalApproved ? "Approved texts are in place." : "The terms of sale and the right-of-withdrawal notice are still placeholders. The owner must supply the approved wording.", "src/lib/legal.ts");
  add("email", "Email delivery", c.email.delivery === "smtp" ? "ready" : "missing", c.email.delivery === "smtp" ? "SMTP is configured." : c.email.delivery === "development_outbox" ? "Development outbox only: nothing is delivered to customers." : "No email provider: customers will not receive account, licence-ready or support emails.", "Deployment environment (SMTP_URL, MAIL_FROM)");
  add("scheduler", "Background jobs scheduler", i.schedulerConfigured ? "ready" : "missing", i.schedulerConfigured ? "JOBS_SECRET is set. Check Admin > Jobs that every job has run recently." : "JOBS_SECRET (32+ characters) is not set, so nothing can call the job endpoint: emails stay queued and stale payments are never settled.", "Deployment environment and the host's scheduler (docs/JOBS.md)");
  add("operator_alerts", "Operator alert email", c.operatorAlerts.recipients === "configured" ? "ready" : "attention", c.operatorAlerts.recipients === "configured" ? `${c.operatorAlerts.count} recipient(s).` : c.operatorAlerts.recipients === "invalid" ? "OPS_ALERT_EMAIL contains an entry that is not an email address." : "No one is emailed about provider refunds and disputes: they appear only under Exceptions.", "Deployment environment (OPS_ALERT_EMAIL)", false);

  // A required check in "attention" (test keys, no HTTPS) is not ready either: it is fine for a rehearsal, not for taking real money.
  const requiredOpen = items.filter((x) => x.required && x.state !== "ready").length;
  return { items, requiredOpen, requiredReady: requiredOpen === 0 };
}
