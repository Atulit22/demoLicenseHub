// Minimal DB-backed rate limiting: fixed windows, one counter row per (limiter, caller, window). Shared by every
// server instance because the counter lives in PostgreSQL, so it works on serverless hosts where in-memory counters
// do not. Callers are identified by a SHA-256 of the limiter name and the identity (client address or session id),
// so the table never holds an address, an email or a token.
//
// Limits are configurable: RATE_LIMITS is an optional JSON object that overrides the defaults below, e.g.
//   RATE_LIMITS={"login":{"limit":5,"windowSec":900},"reveal":{"limit":10,"windowSec":60}}
// Anything invalid in it is ignored (the default applies); it can never switch limiting off.
//
// Client address: the X-Forwarded-For entry written by the outermost trusted proxy, i.e. the TRUSTED_PROXY_HOPS-th
// entry from the RIGHT (default 1: one proxy in front of the app). Entries left of it are whatever the client sent, so
// they are never used: a client cannot pick its own bucket by forging the header. Hosts that overwrite the header
// (one entry) give the same answer. X-Real-IP is used only when there is no X-Forwarded-For. A deployment with no
// proxy at all must not rely on per-address limits. With no address the caller falls into one shared "unknown"
// bucket (fail closed, not open).
//
// Per-address limits alone do not stop a distributed guess at one account, so sign-in and password reset are also
// limited per email address (`account`). The trade-off: someone who knows an email can lock its sign-in for one
// window; the window is short and the account is never disabled.

import { createHash } from "node:crypto";
import type { Db } from "./db/prisma";

export interface Limit {
  limit: number;
  windowSec: number;
}

/** Defaults. Sign-in style limiters are per client address, `account` per email, `reveal` and `payment` per signed-in customer. */
export const DEFAULT_LIMITS = {
  login: { limit: 20, windowSec: 900 },
  account: { limit: 10, windowSec: 900 },
  register: { limit: 10, windowSec: 3600 },
  password: { limit: 10, windowSec: 3600 },
  payment: { limit: 20, windowSec: 600 },
  reveal: { limit: 30, windowSec: 600 },
  orderCancel: { limit: 10, windowSec: 600 },
  // The signed invoice link in the confirmation email (GET /api/invoices/<token>), per client address. The token has 256 bits of MAC, so this limits load, not guessing.
  invoiceLink: { limit: 60, windowSec: 600 },
  // Order creation (POST /api/orders). Every request that passes the other gates counts, a retried one included: 10 per customer per 10
  // minutes is generous for a person (a few price or tax corrections, a retry after a timeout) and bounds one account's stock holding and code
  // guessing. The address budget is looser because many customers can share one (an office, a mobile carrier) and it is counted after the
  // account's own, so one abusive account cannot spend everybody's. A request that sends a discount code also spends the `coupon` budget
  // that the quote uses, so the quote and the order are one guessing surface, not two.
  orderCreate: { limit: 10, windowSec: 600 },
  orderCreateAddress: { limit: 60, windowSec: 600 },
  adminRefund: { limit: 30, windowSec: 600 },
  // Customer email verification and password change have their own buckets, so a burst of password-reset traffic from one address
  // cannot lock people out of verifying their email (or the reverse). verifyEmail is per client address (the token itself has 256 bits
  // of randomness, so this limits load, not guessing); resendVerification is per customer and resendVerificationAddress per client
  // address (two names because a name carries one limit); passwordChange is per customer and counts wrong-password guesses.
  verifyEmail: { limit: 20, windowSec: 3600 },
  resendVerification: { limit: 5, windowSec: 3600 },
  resendVerificationAddress: { limit: 20, windowSec: 3600 },
  passwordChange: { limit: 10, windowSec: 3600 },
  // Checkout quotes (per customer). The quote is where a discount code is tried, so this also bounds code guessing.
  coupon: { limit: 60, windowSec: 600 },
  // Creating a NEW anonymous cart (POST /api/cart without a cart token or session), per client address. It adds a Cart row for a caller who is
  // nobody, so without a limit a script can fill the table (audit S10/A4). 100 per 10 minutes is far above what a person does (one per visit)
  // and tolerates a shared office or mobile-carrier address. Calls by someone who already owns a cart are not counted.
  cartCreate: { limit: 100, windowSec: 600 },
  // Support messages and refund requests (per customer).
  support: { limit: 10, windowSec: 3600 },
  // Personal data export (GET /api/customer/export), per customer: a heavy read of everything about the account; a few per hour is ample.
  dataExport: { limit: 5, windowSec: 3600 },
  // Administrator lifecycle. adminLogin is per client address and adminAccount per email, so a rotated address cannot brute-force one
  // account; adminMfa limits second-factor guesses (per address and per administrator); adminReset covers reset and invitation links;
  // adminSecurity covers a signed-in administrator's own password, two-step and invitation actions.
  adminLogin: { limit: 20, windowSec: 900 },
  adminAccount: { limit: 10, windowSec: 900 },
  adminMfa: { limit: 10, windowSec: 900 },
  adminReset: { limit: 5, windowSec: 3600 },
  adminSecurity: { limit: 15, windowSec: 3600 },
} as const satisfies Record<string, Limit>;

export type LimiterName = keyof typeof DEFAULT_LIMITS;

type Env = Record<string, string | undefined>;

const isLimit = (v: unknown): v is Limit => {
  const l = v as Limit | null;
  return !!l && Number.isInteger(l.limit) && l.limit >= 1 && l.limit <= 100_000 && Number.isInteger(l.windowSec) && l.windowSec >= 1 && l.windowSec <= 86_400;
};

export function limitFor(name: LimiterName, env: Env): Limit {
  try {
    const raw = env.RATE_LIMITS ? (JSON.parse(env.RATE_LIMITS) as Record<string, unknown>) : null;
    const override = raw?.[name];
    if (isLimit(override)) return { limit: override.limit, windowSec: override.windowSec };
  } catch {
    // an unreadable RATE_LIMITS falls back to the defaults
  }
  return DEFAULT_LIMITS[name];
}

/** Number of proxies in front of the app that append to X-Forwarded-For. Invalid values fall back to 1. */
export function trustedHops(env: Env): number {
  const n = Number(env.TRUSTED_PROXY_HOPS);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 1;
}

export interface ProxyDiagnosis {
  hops: number;
  forwardedEntries: number;
  /** What the rate limiter uses for this request. */
  chosen: string;
  /** Netlify's own client-address header, when present (shown for comparison only; nothing trusts it). */
  platformClientIp: string | null;
  verdict: "matches_platform" | "differs_from_platform" | "no_platform_header" | "no_forwarded_header";
}

/**
 * For Admin > Configuration: how the limiter sees THIS request, so an operator can confirm TRUSTED_PROXY_HOPS on a deploy. On Netlify the
 * platform's `x-nf-client-connection-ip` is the visitor's real address: if the chosen entry equals it, the hop count is right.
 */
export function diagnoseClientAddress(headers: Headers, env: Env = {}): ProxyDiagnosis {
  const entries = (headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  const chosen = clientAddress(new Request("http://diagnose.invalid/", { headers }), env);
  const platform = headers.get("x-nf-client-connection-ip")?.trim() || null;
  const verdict = entries.length === 0 ? "no_forwarded_header" : !platform ? "no_platform_header" : platform === chosen ? "matches_platform" : "differs_from_platform";
  return { hops: trustedHops(env), forwardedEntries: entries.length, chosen, platformClientIp: platform, verdict };
}

export function clientAddress(request: Request, env: Env = {}): string {
  const hops = (request.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  if (hops.length) return hops[Math.max(0, hops.length - trustedHops(env))];
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export interface RateDecision {
  allowed: boolean;
  /** Seconds until the window resets. Meaningful when `allowed` is false. */
  retryAfterSec: number;
}

const hash = (name: string, identity: string) => createHash("sha256").update(`${name}\u0000${identity}`).digest("hex");

/** Counts one attempt and says whether it is within the limit. Every call counts, allowed or not. */
export async function consume(db: Db, name: LimiterName, identity: string, now: Date, env: Env): Promise<RateDecision> {
  const { limit, windowSec } = limitFor(name, env);
  const windowMs = windowSec * 1000;
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimitBucket" ("key", "windowStart", "count") VALUES (${hash(name, identity)}, ${windowStart}, 1)
    ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = "RateLimitBucket"."count" + 1
    RETURNING "count"`;
  // Housekeeping: now and then drop windows that ended long ago, so the table stays small.
  if (Math.random() < 0.02) await db.$executeRaw`DELETE FROM "RateLimitBucket" WHERE "windowStart" < ${new Date(now.getTime() - 2 * 86_400_000)}`;
  const count = Number(rows[0]?.count ?? 1);
  return { allowed: count <= limit, retryAfterSec: Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000)) };
}
