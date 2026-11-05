// Minimal DB-backed rate limiting: fixed windows, one counter row per (limiter, caller, window). Shared by every
// server instance because the counter lives in PostgreSQL, so it works on serverless hosts where in-memory counters
// do not. Callers are identified by a SHA-256 of the limiter name and the identity (client address or session id),
// so the table never holds an address, an email or a token.
//
// Limits are configurable: RATE_LIMITS is an optional JSON object that overrides the defaults below, e.g.
//   RATE_LIMITS={"login":{"limit":5,"windowSec":900},"reveal":{"limit":10,"windowSec":60}}
// Anything invalid in it is ignored (the default applies); it can never switch limiting off.
//
// Client address: the first hop of X-Forwarded-For, or X-Real-IP. These headers are only trustworthy behind a
// reverse proxy that sets them (every common host does); a deployment without one must not rely on per-address limits.
// With no address at all the caller falls into one shared "unknown" bucket (fail closed, not open).

import { createHash } from "node:crypto";
import type { Db } from "./db/prisma";

export interface Limit {
  limit: number;
  windowSec: number;
}

/** Defaults. Sign-in style limiters are per client address; `reveal` and `payment` are per signed-in customer. */
export const DEFAULT_LIMITS = {
  login: { limit: 20, windowSec: 900 },
  register: { limit: 10, windowSec: 3600 },
  password: { limit: 10, windowSec: 3600 },
  payment: { limit: 20, windowSec: 600 },
  reveal: { limit: 30, windowSec: 600 },
  orderCancel: { limit: 10, windowSec: 600 },
  adminRefund: { limit: 30, windowSec: 600 },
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

export function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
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
