// Safeguards for the DEMONSTRATION environment: pure functions, no I/O, no database. Used by `npm run db:seed-demo` and
// `npm run db:reset-demo`, and tested in demoSafety.test.ts.
//
// The demo has its own database, its own Stripe TEST keys and its own ENCRYPTION_KEY. Nothing here can make a production
// database a legal target: every rule below fails CLOSED (anything unrecognised is refused).

import { randomInt } from "node:crypto";

/** Written into ProductVariant.sourceName for every demo product. Reset and the mixing check key on it. */
export const DEMO_SOURCE_NAME = "DEMO DATA ONLY";
/** Every synthetic licence key starts with this; the key-shape rules of the real importer still apply to it. */
export const DEMO_KEY_PREFIX = "DEMO-";
export const DEMO_PRODUCT_ID_PREFIX = "demo-";
export const DEMO_PUBLISHER_SLUG = "demo-publisher";
export const DEMO_CATEGORY_SLUG = "demo-software";
export const DEMO_SUPPLIER_SLUG = "demo-supplier";
export const DEMO_CUSTOMER_NAME = "Demo Customer";
export const DEMO_ADMIN_NAME = "Demo Administrator";

/** Domains reserved by RFC 2606 / 6761 for documentation and testing: mail to them can never reach a real person. */
const SYNTHETIC_EMAIL = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|net|org)|[a-z0-9-]+\.(?:test|example|invalid)|test|example|invalid)$/i;
export const isSyntheticEmail = (email: string): boolean => SYNTHETIC_EMAIL.test(email.trim());

export const DEMO_PRODUCTS = [
  { id: "demo-office-suite", name: "Demo Office Suite", label: "1 device", sku: "DEMO-OFFICE-1", priceCents: 4900, keys: 12, platforms: ["Windows"] },
  { id: "demo-office-suite-5", name: "Demo Office Suite", label: "5 devices", sku: "DEMO-OFFICE-5", priceCents: 14900, keys: 8, platforms: ["Windows", "macOS"] },
  { id: "demo-security-pro", name: "Demo Security Pro", label: "3 devices, 1 year", sku: "DEMO-SEC-3", priceCents: 2900, keys: 15, platforms: ["Windows", "macOS", "Android"] },
  { id: "demo-design-studio", name: "Demo Design Studio", label: "1 user", sku: "DEMO-DESIGN-1", priceCents: 9900, keys: 6, platforms: ["Windows", "macOS"] },
] as const;

/** DEMO-<TAG>-ONLY-0001: obviously synthetic, never a real vendor key format. */
export function demoKey(sku: string, n: number): string {
  const tag = sku.replace(/^DEMO-/, "").replace(/[^A-Z0-9]/g, "");
  return `${DEMO_KEY_PREFIX}${tag}-ONLY-${String(n).padStart(4, "0")}`;
}
export const isDemoKey = (key: string): boolean => key.startsWith(DEMO_KEY_PREFIX) && /-ONLY-\d{4}$/.test(key);

const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/**
 * 24 characters from an unambiguous 56-character alphabet (about 139 bits), drawn with crypto.randomInt (uniform, no modulo bias), plus a
 * fixed "-7!" tail so any composition rule an owner later adds is already satisfied. Never derived from anything known; the caller prints it
 * once and stores only its hash.
 */
export function generateDemoPassword(): string {
  return Array.from({ length: 24 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("") + "-7!";
}

type Env = Record<string, string | undefined>;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const hostOf = (url: string | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};

export interface DemoTarget {
  ok: boolean;
  errors: string[];
  warnings: string[];
  dbName: string;
  host: string;
}

export interface DemoArgs {
  /** --database <name>: the operator types the database name back to confirm. */
  database?: string;
  /** --allow-remote: the database is not on this machine (the normal case for a hosted demo database). */
  allowRemote?: boolean;
}

/**
 * Decides whether this process may write or delete demo data. Every error is a reason to stop BEFORE any connection is opened.
 *  - the database NAME must contain "demo", must not contain "prod"/"live", and must be typed back (--database);
 *  - NODE_ENV=production is refused;
 *  - a database that is not on this machine needs --allow-remote;
 *  - the fake payment provider is refused unless the site URL is local (a public site with fake payments hands out licence keys for free);
 *  - a Stripe LIVE key (sk_live_/rk_live_) is refused outright: the demo uses TEST mode only.
 */
export function evaluateDemoTarget(env: Env, args: DemoArgs, opts: { needsEncryptionKey?: boolean } = {}): DemoTarget {
  const errors: string[] = [];
  const warnings: string[] = [];
  let dbName = "";
  let host = "";
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) errors.push("DATABASE_URL is not set");
  else {
    try {
      const u = new URL(databaseUrl);
      dbName = decodeURIComponent(u.pathname.replace(/^\//, ""));
      host = u.hostname.toLowerCase();
    } catch {
      errors.push("DATABASE_URL is not a valid URL");
    }
  }
  if (dbName) {
    if (!/demo/i.test(dbName)) errors.push(`the database name "${dbName}" does not contain "demo"; demo data goes only into a database created for the demo`);
    if (/prod|live/i.test(dbName)) errors.push(`the database name "${dbName}" looks like a production database ("prod"/"live"); refusing`);
    if (args.database !== dbName) errors.push(`type the database name to confirm: --database ${dbName}`);
  }
  if (env.NODE_ENV === "production") errors.push("NODE_ENV=production: demo seeding is refused in a production process");
  if (host && !LOCAL_HOSTS.has(host) && !args.allowRemote) errors.push(`DATABASE_URL points at ${host}, not this machine; add --allow-remote if this is the demo database`);

  const providers = (env.PAYMENT_PROVIDERS ?? env.PAYMENT_PROVIDER ?? "").split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  const provider = providers.includes("fake") ? "fake" : providers.includes("stripe") ? "stripe" : (providers[0] ?? "");
  if (providers.includes("paypal") && (env.PAYPAL_ENVIRONMENT ?? "").trim().toLowerCase() !== "sandbox") errors.push("PAYPAL_ENVIRONMENT must be sandbox in the demo environment (PayPal LIVE moves real money)");
  const siteHost = hostOf(env.NEXT_PUBLIC_SITE_URL);
  if (provider === "fake" && !(siteHost && LOCAL_HOSTS.has(siteHost))) {
    errors.push("PAYMENT_PROVIDER=fake is only allowed with a local NEXT_PUBLIC_SITE_URL (localhost): a public site must never run the fake payment provider");
  }
  const secret = (env.PAYMENT_SECRET_KEY ?? "").trim();
  if (/^(?:sk|rk)_live_/i.test(secret)) errors.push("PAYMENT_SECRET_KEY is a Stripe LIVE key; the demo environment uses Stripe TEST mode only");
  else if (provider === "stripe" && secret && !/^(?:sk|rk)_test_/i.test(secret)) errors.push("PAYMENT_SECRET_KEY does not look like a Stripe TEST key (sk_test_/rk_test_)");
  if (provider === "stripe" && !secret) warnings.push("PAYMENT_SECRET_KEY is not set; checkout stays off until a Stripe TEST key is configured");

  if (opts.needsEncryptionKey !== false && Buffer.from(env.ENCRYPTION_KEY ?? "", "base64").length !== 32) {
    errors.push("ENCRYPTION_KEY must be set (32 bytes, base64): the same value the demo site uses, or the stocked keys could never be revealed");
  }
  return { ok: errors.length === 0, errors, warnings, dbName, host };
}

/** The demo customer (and any extra address the operator gives) must be an address that can never reach a real person. */
export function checkCustomerEmail(email: string): string | null {
  return isSyntheticEmail(email) ? null : `the demo customer's email must end in a reserved domain (example.com/.net/.org, .test, .example, .invalid), not "${email}"`;
}

/**
 * `npm run db:fixtures` writes KNOWN development passwords (see scripts/dev-fixtures.ts). It must never reach a demo, staging or production
 * database, whatever the host: the database name is checked as well as the host. Returns the reason, or null when the name is acceptable.
 */
export function fixturesTargetProblem(dbName: string): string | null {
  return /demo|prod|live|staging|stage/i.test(dbName)
    ? `the database "${dbName}" looks like a demo, staging or production database; db:fixtures writes known passwords and never runs there (use db:seed-demo for a demo)`
    : null;
}
