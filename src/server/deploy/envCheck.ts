// Deployment environment check (npm run deploy:check-env, docs/NETLIFY.md section 11). A pure function: it reads an environment object and
// returns findings. It never reads files, the network or the database, never changes anything, and never switches commerce on.
//
// SECRECY RULE: a finding is built only from fixed wording and the NAME of a variable. No value, no part of a value, no host name, no user
// name and no length of a secret is ever put in a message (a test feeds sentinel values through every check and searches the output).

import { parsePaymentHoldMinutes, parseOpsAlertEmails, parsePaymentProviders } from "../commerce/config";
import { parseTaxConfig } from "../commerce/tax";

export type Level = "PASS" | "FAIL" | "WARNING";
export type Mode = "staging" | "production";
export interface Finding {
  level: Level;
  name: string;
  message: string;
}
type Env = Record<string, string | undefined>;

const val = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
const PLACEHOLDER = /placeholder|changeme|change-me|replace[-_ ]?me|your[-_ ]|example|<[^>]*>|\.\.\.|xxxx|fixture|dummy|todo/i;
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\])$/i;

/** Everything a deployment of this app can need, in the order they are reported. */
export function checkEnv(env: Env, mode: Mode, options: { expectedSiteUrl?: string; productionEnv?: Env } = {}): Finding[] {
  const out: Finding[] = [];
  const add = (level: Level, name: string, message: string) => out.push({ level, name, message });
  const production = mode === "production";
  const commerceRequested = env.COMMERCE_ENABLED?.trim() === "true";
  /** Needed before ordering is switched on: a FAIL when it is already requested, otherwise a WARNING. */
  const missingForCommerce = (name: string, what: string) =>
    add(commerceRequested ? "FAIL" : "WARNING", name, commerceRequested ? `not set, and COMMERCE_ENABLED is true: ${what}` : `not set (${what}); required before COMMERCE_ENABLED=true`);

  // ---- 1. commerce switch: reported, never changed ----
  const ce = val(env.COMMERCE_ENABLED);
  if (commerceRequested) add("PASS", "COMMERCE_ENABLED", "true: ordering is requested; every variable it needs is checked below as required");
  else if (ce === null || ce === "false") add("WARNING", "COMMERCE_ENABLED", "off (expected for the first deploy); this script never changes it");
  else add("WARNING", "COMMERCE_ENABLED", 'set to something other than the exact value "true", so ordering stays off');

  // ---- 2. site URL ----
  const siteRaw = val(env.NEXT_PUBLIC_SITE_URL);
  let siteOrigin: string | null = null;
  if (!siteRaw) add("FAIL", "NEXT_PUBLIC_SITE_URL", "not set (every login and POST would be refused as origin_not_allowed)");
  else {
    try {
      const u = new URL(siteRaw);
      const problems: string[] = [];
      if (u.protocol !== "https:") problems.push("must be https");
      if (LOCAL_HOST.test(u.hostname)) problems.push("must not be a local address");
      if (u.username || u.password) problems.push("must not contain credentials");
      if (u.pathname !== "/" || u.search || u.hash) problems.push("must be an origin only (no path, query or fragment)");
      if (siteRaw.endsWith("/")) problems.push("must not end with a slash");
      if (problems.length) add("FAIL", "NEXT_PUBLIC_SITE_URL", problems.join("; "));
      else {
        siteOrigin = u.origin;
        add("PASS", "NEXT_PUBLIC_SITE_URL", "a bare https origin");
        if (production && u.hostname.endsWith(".netlify.app")) add("WARNING", "NEXT_PUBLIC_SITE_URL", "a netlify.app address in production mode; use your own domain for the real launch");
      }
    } catch {
      add("FAIL", "NEXT_PUBLIC_SITE_URL", "not a valid URL");
    }
  }
  const expected = val(options.expectedSiteUrl);
  if (expected) {
    let exp: string | null = null;
    try {
      exp = new URL(expected).origin;
    } catch {
      add("FAIL", "--site-url", "the expected site address is not a valid URL");
    }
    if (exp) add(siteOrigin === exp ? "PASS" : "FAIL", "NEXT_PUBLIC_SITE_URL", siteOrigin === exp ? "matches the expected deployed address" : "does NOT match the expected deployed address (the CSRF check and Stripe return links would break)");
  }
  const platformUrl = val(env.URL);
  if (platformUrl && siteOrigin) {
    try {
      if (new URL(platformUrl).origin !== siteOrigin) add("WARNING", "NEXT_PUBLIC_SITE_URL", "differs from the platform's own site address (URL); fine when a custom domain is primary, otherwise a mistake");
    } catch {
      /* the platform value is not ours to judge */
    }
  }

  // ---- 2b. staging isolation: nothing shared with production (only when the production values were supplied for the comparison) ----
  if (!production && options.productionEnv) {
    const prod = options.productionEnv;
    const dbKey = (raw: string | undefined) => {
      try {
        const u = new URL(val(raw) ?? "");
        return `${u.hostname.toLowerCase().replace(/-pooler(?=\.)/, "")}${u.pathname}`;
      } catch {
        return null;
      }
    };
    const a = dbKey(env.DATABASE_URL);
    const b = dbKey(prod.DATABASE_URL);
    if (a && b) add(a === b ? "FAIL" : "PASS", "DATABASE_URL", a === b ? "staging points at the PRODUCTION database (same server and database name): use a disposable database" : "differs from the production database (server and database name)");
    else add("WARNING", "DATABASE_URL", "could not compare with the production database (one side is missing or not a URL)");
    for (const name of ["ENCRYPTION_KEY", "JOBS_SECRET"] as const) {
      const x = val(env[name]);
      const y = val(prod[name]);
      if (x && y) add(x === y ? "FAIL" : "PASS", name, x === y ? "identical to the production value: generate a separate one for staging" : "differs from production");
    }
  }

  // ---- 3. database ----
  const dbRaw = val(env.DATABASE_URL);
  if (!dbRaw) add("FAIL", "DATABASE_URL", "not set");
  else {
    let db: URL | null = null;
    try {
      db = new URL(dbRaw);
    } catch {
      add("FAIL", "DATABASE_URL", "not a valid connection URL");
    }
    if (db) {
      const problems: string[] = [];
      if (!/^postgres(ql)?:$/.test(db.protocol)) problems.push("scheme must be postgresql://");
      if (!db.username || !db.password) problems.push("must contain a user and a password");
      if (LOCAL_HOST.test(db.hostname)) problems.push("points at this machine, not a managed database");
      if (PLACEHOLDER.test(dbRaw)) problems.push("looks like a placeholder");
      if (problems.length) add("FAIL", "DATABASE_URL", problems.join("; "));
      else add("PASS", "DATABASE_URL", "a postgresql:// URL with credentials and a remote host");

      const ssl = (db.searchParams.get("sslmode") ?? "").toLowerCase();
      const strong = ["require", "verify-ca", "verify-full"].includes(ssl) || db.searchParams.get("ssl") === "true";
      if (strong) add("PASS", "DATABASE_URL", "TLS is requested (sslmode)");
      else add(production ? "FAIL" : "WARNING", "DATABASE_URL", "TLS is not requested: add sslmode=require (or the provider's equivalent)");

      const host = db.hostname.toLowerCase();
      const pooled = /pooler|pgbouncer/.test(host) || db.searchParams.get("pgbouncer") === "true" || ["6543", "6432"].includes(db.port);
      add(pooled ? "PASS" : "WARNING", "DATABASE_URL", pooled ? "looks like a pooled (PgBouncer-style) endpoint" : "cannot be recognised as a pooled endpoint; confirm in the provider that this is its transaction-mode pooled string (serverless opens many connections)");

      const user = decodeURIComponent(db.username);
      if (user === "licensehub_app_login") add("PASS", "DATABASE_URL", "connects as the least-privilege runtime role");
      else if (user === "postgres") add(production ? "FAIL" : "WARNING", "DATABASE_URL", "connects as the superuser; the application must use the least-privilege role (prisma/roles.sql)");
      else add("WARNING", "DATABASE_URL", "does not connect as licensehub_app_login; if this is the table owner, the audit-log protections rest on triggers only (prisma/roles.sql)");
    }
  }
  const poolMax = val(env.DATABASE_POOL_MAX);
  if (poolMax !== null) add(/^\d{1,2}$/.test(poolMax) && Number(poolMax) >= 1 && Number(poolMax) <= 50 ? "PASS" : "WARNING", "DATABASE_POOL_MAX", /^\d{1,2}$/.test(poolMax) && Number(poolMax) >= 1 && Number(poolMax) <= 50 ? "a valid pool size" : "invalid, so the default applies (3 on Netlify)");

  // ---- 4. encryption key ----
  const keyRaw = val(env.ENCRYPTION_KEY);
  if (!keyRaw) add("FAIL", "ENCRYPTION_KEY", "not set (licence keys cannot be stored)");
  else {
    const bytes = /^[A-Za-z0-9+/]+={0,2}$/.test(keyRaw) ? Buffer.from(keyRaw, "base64") : null;
    if (!bytes || bytes.length !== 32) add("FAIL", "ENCRYPTION_KEY", "must be standard base64 that decodes to exactly 32 bytes");
    else {
      add("PASS", "ENCRYPTION_KEY", "base64 that decodes to exactly 32 bytes");
      if (new Set(bytes).size < 8 || PLACEHOLDER.test(keyRaw)) add("FAIL", "ENCRYPTION_KEY", "has too little variety or looks like a placeholder: generate it with crypto.randomBytes(32)");
      if (bytes.toString("base64") !== keyRaw) add("WARNING", "ENCRYPTION_KEY", "is not in canonical base64 form");
    }
  }

  // ---- 5. jobs secret ----
  const jobs = val(env.JOBS_SECRET);
  if (!jobs) add("FAIL", "JOBS_SECRET", "not set (the job endpoint answers 503 and the scheduled functions fail)");
  else {
    if (jobs.length < 32) add("FAIL", "JOBS_SECRET", "shorter than the 32-character minimum");
    else if (PLACEHOLDER.test(jobs) || new Set(jobs).size < 10) add("FAIL", "JOBS_SECRET", "looks like a placeholder or has too little variety");
    else add("PASS", "JOBS_SECRET", "meets the 32-character minimum");
    if (/\s/.test(jobs)) add("FAIL", "JOBS_SECRET", "contains whitespace, which an Authorization header cannot carry");
  }

  // ---- 6. proxy hops ----
  const hopsRaw = val(env.TRUSTED_PROXY_HOPS);
  if (!hopsRaw) add("FAIL", "TRUSTED_PROXY_HOPS", "not set (use 1 on Netlify); rate limiting would silently assume one proxy");
  else if (!/^\d{1,2}$/.test(hopsRaw) || Number(hopsRaw) < 1 || Number(hopsRaw) > 10) add("FAIL", "TRUSTED_PROXY_HOPS", "must be a whole number from 1 to 10");
  else if (hopsRaw !== "1") add("WARNING", "TRUSTED_PROXY_HOPS", "not 1; Netlify's edge is the one proxy unless another CDN or proxy sits in front of it");
  else add("PASS", "TRUSTED_PROXY_HOPS", "1 (confirm on the live site that the rate limiter sees visitor addresses: docs/NETLIFY.md)");

  // ---- 7. payments (Stripe and/or PayPal) ----
  const listName = val(env.PAYMENT_PROVIDERS) ? "PAYMENT_PROVIDERS" : "PAYMENT_PROVIDER";
  const providers = parsePaymentProviders(env);
  if (val(env.PAYMENT_PROVIDERS) && val(env.PAYMENT_PROVIDER) && parsePaymentProviders({ PAYMENT_PROVIDER: env.PAYMENT_PROVIDER }).join(",") !== providers.join(",")) add("WARNING", "PAYMENT_PROVIDER", "ignored: PAYMENT_PROVIDERS is set and takes precedence; remove one of them to avoid confusion");
  if (providers.length === 0) missingForCommerce("PAYMENT_PROVIDER", "use stripe, paypal, or PAYMENT_PROVIDERS=stripe,paypal");
  else if (providers.includes("fake")) add("FAIL", listName, "includes fake, which moves no money and is refused in production; use stripe and/or paypal");
  else if (providers.some((p) => p !== "stripe" && p !== "paypal")) add("FAIL", listName, "must name only stripe and/or paypal");
  else add("PASS", listName, providers.length > 1 ? "stripe and paypal (customers choose at checkout)" : providers[0]);
  // With no provider named, Stripe's variables are still reported (Stripe was the only provider before PayPal; most deployments use it).
  const stripeListed = providers.length === 0 || providers.includes("stripe");
  const paypalListed = providers.includes("paypal");

  if (stripeListed) {
    const sk = val(env.PAYMENT_SECRET_KEY);
    if (!sk) missingForCommerce("PAYMENT_SECRET_KEY", "Stripe secret or restricted key");
    else {
      const m = /^(sk|rk)_(test|live)_[A-Za-z0-9]{16,}$/.exec(sk);
      if (!m || PLACEHOLDER.test(sk)) add("FAIL", "PAYMENT_SECRET_KEY", "must be a Stripe sk_/rk_ test or live key (wrong prefix, too short, or a placeholder)");
      else if (m[2] === "live") add(production ? "PASS" : "FAIL", "PAYMENT_SECRET_KEY", production ? "a LIVE key: real money; only after the production gate is signed off" : "a LIVE key in staging mode: refused, use a test key");
      else add(production ? "WARNING" : "PASS", "PAYMENT_SECRET_KEY", production ? "a TEST key: no real money moves (right for the first rehearsal, wrong for launch)" : "a test-mode key");
      if (m && m[1] === "rk") add("WARNING", "PAYMENT_SECRET_KEY", "restricted key: it needs Checkout Sessions (write, read) and Refunds (write)");
    }
    const wh = val(env.PAYMENT_WEBHOOK_SECRET);
    if (!wh) missingForCommerce("PAYMENT_WEBHOOK_SECRET", "the whsec_ signing secret of the Stripe endpoint");
    else add(/^whsec_[A-Za-z0-9]{16,}$/.test(wh) && !PLACEHOLDER.test(wh) ? "PASS" : "FAIL", "PAYMENT_WEBHOOK_SECRET", /^whsec_[A-Za-z0-9]{16,}$/.test(wh) && !PLACEHOLDER.test(wh) ? "has the whsec_ prefix" : "must start with whsec_ and be the endpoint's real signing secret (not a placeholder)");
  }

  if (paypalListed) {
    const id = val(env.PAYPAL_CLIENT_ID);
    if (!id) missingForCommerce("PAYPAL_CLIENT_ID", "the client id of the PayPal REST app (developer dashboard > Apps & Credentials)");
    else add(/^[A-Za-z0-9_-]{20,128}$/.test(id) && !PLACEHOLDER.test(id) ? "PASS" : "FAIL", "PAYPAL_CLIENT_ID", /^[A-Za-z0-9_-]{20,128}$/.test(id) && !PLACEHOLDER.test(id) ? "looks like a PayPal client id" : "does not look like a PayPal REST app client id (or is a placeholder)");
    const secret = val(env.PAYPAL_CLIENT_SECRET);
    if (!secret) missingForCommerce("PAYPAL_CLIENT_SECRET", "the secret of the same PayPal REST app");
    else add(/^[A-Za-z0-9_-]{20,128}$/.test(secret) && !PLACEHOLDER.test(secret) ? "PASS" : "FAIL", "PAYPAL_CLIENT_SECRET", /^[A-Za-z0-9_-]{20,128}$/.test(secret) && !PLACEHOLDER.test(secret) ? "set" : "does not look like a PayPal REST app secret (or is a placeholder)");
    const hook = val(env.PAYPAL_WEBHOOK_ID);
    if (!hook) missingForCommerce("PAYPAL_WEBHOOK_ID", "the id of the webhook registered for /api/payments/webhook/paypal on this site");
    else add(/^[A-Za-z0-9]{5,64}$/.test(hook) && !PLACEHOLDER.test(hook) ? "PASS" : "FAIL", "PAYPAL_WEBHOOK_ID", /^[A-Za-z0-9]{5,64}$/.test(hook) && !PLACEHOLDER.test(hook) ? "set" : "does not look like a PayPal webhook id (or is a placeholder)");
    const ppEnv = val(env.PAYPAL_ENVIRONMENT)?.toLowerCase() ?? null;
    if (!ppEnv) missingForCommerce("PAYPAL_ENVIRONMENT", "sandbox or live; never defaulted");
    else if (ppEnv === "live") add(production ? "PASS" : "FAIL", "PAYPAL_ENVIRONMENT", production ? "LIVE: real money; only after the production gate is signed off" : "LIVE in staging mode: refused, use sandbox");
    else if (ppEnv === "sandbox") add(production ? "WARNING" : "PASS", "PAYPAL_ENVIRONMENT", production ? "SANDBOX: no real money moves (right for the first rehearsal, wrong for launch)" : "sandbox");
    else add("FAIL", "PAYPAL_ENVIRONMENT", "must be sandbox or live");
  }

  // Fulfilment is always manual (staff select the key and approve each paid order). The old FULFILMENT_MODE setting no longer exists.
  if (val(env.FULFILMENT_MODE) !== null) add("FAIL", "FULFILMENT_MODE", "no longer exists: licences are never delivered automatically. Remove the variable");

  if (env.PAYMENT_HOLD_MINUTES !== undefined && val(env.PAYMENT_HOLD_MINUTES) !== null) add(parsePaymentHoldMinutes(env.PAYMENT_HOLD_MINUTES) === null ? "FAIL" : "PASS", "PAYMENT_HOLD_MINUTES", parsePaymentHoldMinutes(env.PAYMENT_HOLD_MINUTES) === null ? "must be a whole number from 30 to 120" : "within 30 to 120");

  // ---- 8. tax rules ----
  const tax = val(env.TAX_RULES_JSON);
  if (!tax) missingForCommerce("TAX_RULES_JSON", "supplied by the owner or accountant; no rate is built in");
  else {
    try {
      const n = parseTaxConfig(tax).rules.length;
      add(n > 0 ? "PASS" : "FAIL", "TAX_RULES_JSON", n > 0 ? "valid, with at least one rule" : "valid but empty: orders cannot be created");
      add("WARNING", "TAX_RULES_JSON", "this script cannot tell whether the rates are right: the owner or an accountant must confirm them");
    } catch {
      add("FAIL", "TAX_RULES_JSON", "not a valid rule list (see .env.example)");
    }
  }

  // ---- 9. email ----
  const smtp = val(env.SMTP_URL);
  const from = val(env.MAIL_FROM);
  if (!smtp || !from) missingForCommerce("SMTP_URL / MAIL_FROM", "both are needed; customers cannot verify their email without them");
  else {
    let ok = true;
    try {
      const u = new URL(smtp);
      if (!/^smtps?:$/.test(u.protocol)) throw new Error("scheme");
      add(u.protocol === "smtps:" ? "PASS" : "WARNING", "SMTP_URL", u.protocol === "smtps:" ? "smtps:// (implicit TLS)" : "smtp:// without implicit TLS; confirm the provider upgrades the connection (STARTTLS)");
      if (!u.username || !u.password) add("WARNING", "SMTP_URL", "has no credentials; most providers need them");
      if (PLACEHOLDER.test(smtp)) {
        ok = false;
        add("FAIL", "SMTP_URL", "looks like a placeholder");
      }
    } catch {
      ok = false;
      add("FAIL", "SMTP_URL", "must be an smtp:// or smtps:// URL");
    }
    const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(addr)) add("FAIL", "MAIL_FROM", "must contain a valid sender address");
    else if (/@(example\.|localhost)|\.test$/i.test(addr)) add("FAIL", "MAIL_FROM", "uses an example or test domain; use a sender on a domain verified with the provider (SPF, DKIM, DMARC)");
    else if (ok) add("PASS", "MAIL_FROM", "a valid sender address (domain verification cannot be checked here)");
  }

  // ---- 10. the rest ----
  const ops = parseOpsAlertEmails(env.OPS_ALERT_EMAIL);
  if (!val(env.OPS_ALERT_EMAIL)) add("WARNING", "OPS_ALERT_EMAIL", "not set: nobody is emailed about refunds or disputes made outside Tresbizz (the Admin > Exceptions entry still exists)");
  else add(ops.invalid || ops.emails.length === 0 ? "FAIL" : "PASS", "OPS_ALERT_EMAIL", ops.invalid || ops.emails.length === 0 ? "contains an invalid address or more than 5 addresses" : "valid");

  if (val(env.ADMIN_MFA_REQUIRED) === "false") add(production ? "FAIL" : "WARNING", "ADMIN_MFA_REQUIRED", "two-step verification is switched off for administrators");
  else add("PASS", "ADMIN_MFA_REQUIRED", "two-step verification is required (the default in production)");

  const rl = val(env.RATE_LIMITS);
  if (rl) {
    let good = false;
    try {
      const parsed: unknown = JSON.parse(rl);
      good = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
    } catch {
      good = false;
    }
    add(good ? "PASS" : "WARNING", "RATE_LIMITS", good ? "a JSON object" : "not a JSON object, so the defaults apply");
  }
  const revealed = val(env.REFUND_REVEALED_KEYS);
  add("PASS", "REFUND_REVEALED_KEYS", revealed === "allow" ? "allow: refunds of already-revealed keys are possible with an acknowledgement (a business decision)" : "deny (the default)");

  // ---- 11. cross-checks ----
  const secrets: Array<[string, string | null]> = [["ENCRYPTION_KEY", keyRaw], ["JOBS_SECRET", jobs], ["PAYMENT_SECRET_KEY", val(env.PAYMENT_SECRET_KEY)], ["PAYMENT_WEBHOOK_SECRET", val(env.PAYMENT_WEBHOOK_SECRET)], ["PAYPAL_CLIENT_SECRET", val(env.PAYPAL_CLIENT_SECRET)]];
  const reused = secrets.filter(([, a], i) => a && secrets.some(([, b], j) => j !== i && a === b)).map(([n]) => n);
  add(reused.length ? "FAIL" : "PASS", "SECRETS", reused.length ? `${reused.join(", ")} share one value: every secret must be its own` : "no two secrets share a value");
  const publicSecrets = Object.keys(env).filter((k) => /^NEXT_PUBLIC_(DATABASE|PAYMENT|ENCRYPTION|SECRET|KEY|JOBS|SMTP|PAYPAL_(CLIENT_)?SECRET)/.test(k));
  if (publicSecrets.length) add("FAIL", "NEXT_PUBLIC_*", `${publicSecrets.join(", ")} would be published to every browser: remove`);
  else add("PASS", "NEXT_PUBLIC_*", "no secret-named variable is exposed to browsers");
  return out;
}

export function summarise(findings: Finding[]): { pass: number; fail: number; warning: number } {
  return { pass: findings.filter((f) => f.level === "PASS").length, fail: findings.filter((f) => f.level === "FAIL").length, warning: findings.filter((f) => f.level === "WARNING").length };
}

/** One line per finding. Only the level, a variable name and fixed wording. */
export function formatFindings(findings: Finding[]): string {
  return findings.map((f) => `${f.level.padEnd(7)} ${f.name.padEnd(26)} ${f.message}`).join("\n");
}
