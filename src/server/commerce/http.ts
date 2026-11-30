// Shared plumbing for the commerce API routes. Server-only; no framework imports, so handlers are plain
// `(Request) => Promise<Response>` functions that tests call directly.
//
// Every route runs the same gates, in this order:
//   1. request shape     JSON content type and a size cap (mutating methods)
//   2. origin            state-changing requests must come from NEXT_PUBLIC_SITE_URL (CSRF defence, in
//                        addition to the SameSite attribute on the session cookies)
//   3. authentication    the session comes from a server-validated cookie (auth/authenticate.ts); routes that
//                        need a customer or admin refuse anonymous callers (401)
//   4. authorization     wrong identity class or missing permission -> 403 (auth/authorization.ts); this runs
//                        BEFORE the body is read, so a caller who may not use a route learns nothing from it
//   5. validation        strict body parsing; server-owned fields (price, total, tax, status...) are rejected
//   6. commerce switch   503 `commerce_disabled` unless config.enabled (see config.ts). Account routes (sign-in,
//                        profile, addresses, admin) set `commerce: "open"`: they are not commerce
//   7. the operation     runs against the repositories; failures are mapped to a stable error code and
//                        never leak SQL, Prisma messages, stack traces or secrets (see errors.ts)
//
// Rate limiting (src/server/rateLimit.ts) runs last, just before the operation, so refused requests are not counted;
// docs/AUTHENTICATION.md lists the limiters and the routes that use them.

import { clientAddress, consume, type LimiterName } from "../rateLimit";
import { createHash, timingSafeEqual } from "node:crypto";
import { authenticateRequest } from "../auth/authenticate";
import { authorize, type AuthLevel } from "../auth/authorization";
import { defaultEmailSender, type EmailSender } from "../auth/email";
import { defaultMailTransport, type MailTransport } from "../mail/transport";
import type { Audience, Permission, Session } from "../auth/types";
import { readCappedText } from "../security/body";
import { loadConfig, type CommerceConfig } from "./config";
import { fail, ok, type Result } from "./validation";
import { errorResponse } from "./errors";
import { log } from "../logger";
import type { PrismaClient } from "../db/prisma";

export type { AuthLevel } from "../auth/authorization";
export type { Session } from "../auth/types";

export function jsonError(status: number, code: string, message?: string, details?: string[]): Response {
  return Response.json({ error: { code, ...(message ? { message } : {}), ...(details ? { details } : {}) } }, { status, headers: { "Cache-Control": "no-store" } });
}

/** The 429 every limiter answers with, so a handler that spends a budget itself (the coupon budget on order creation) answers the same way. */
export function rateLimitedResponse(retryAfterSec: number): Response {
  return Response.json({ error: { code: "rate_limited", message: "Too many attempts. Please wait and try again." } }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(retryAfterSec) } });
}

/** A PDF download: private, never cached, never sniffed. */
export function pdfResponse(bytes: Uint8Array, filename: string): Response {
  return new Response(bytes as unknown as BodyInit, { status: 200, headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}

export function jsonOk(body: unknown, status = 200, cookies: readonly string[] = []): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return Response.json(body, { status, headers });
}

const MAX_BODY_BYTES = 16 * 1024;

export async function readJson(request: Request, maxBytes = MAX_BODY_BYTES): Promise<Result<unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json(\s*;|$)/i.test(type)) return fail("content-type must be application/json");
  // Capped while reading (declared Content-Length first, then counted bytes): an oversized body is abandoned, never buffered (audit S6).
  const body = await readCappedText(request, maxBytes);
  if (!body.ok) return fail(body.reason === "too_large" ? "body is too large" : "body could not be read");
  try {
    return ok(JSON.parse(body.text));
  } catch {
    return fail("body is not valid JSON");
  }
}

/** True when the browser reports that another site started this request. A missing header (curl, server-to-server, old browsers) is not cross-site. */
export function crossSiteRequest(request: Request): boolean {
  return (request.headers.get("sec-fetch-site") ?? "").trim().toLowerCase() === "cross-site";
}

/** True when the request's Origin is the site's own. A missing Origin on a mutating request is refused. */
export function originAllowed(request: Request, config: CommerceConfig): boolean {
  const origin = request.headers.get("origin");
  if (!origin || !config.siteUrl) return false;
  try {
    return new URL(origin).origin === new URL(config.siteUrl).origin;
  } catch {
    return false;
  }
}

type Env = Record<string, string | undefined>;

/** Everything a handler needs from outside, injectable so tests run the real handlers against a test database. */
export interface ApiDeps {
  env: Env;
  /** Overridable in tests. The default validates the session cookie against the database. */
  authenticate?: (request: Request, audience: Audience) => Promise<Session | null>;
  email: EmailSender;
  /** Outbound transactional mail (the outbox sender job). */
  mail: MailTransport;
  db: () => Promise<PrismaClient>;
  now: () => Date;
  /** Runs after every successful administrator mutation, before the response is sent: expires the storefront's cached catalogue reads. */
  afterAdminWrite: () => Promise<void>;
}

export function defaultDeps(): ApiDeps {
  return {
    env: process.env,
    email: defaultEmailSender(),
    mail: defaultMailTransport(),
    db: async () => (await import("../db/prisma")).getDb(),
    now: () => new Date(),
    afterAdminWrite: async () => (await import("../../lib/catalogue")).invalidateCatalogue(),
  };
}

export interface RouteContext<T> {
  request: Request;
  config: CommerceConfig;
  email: EmailSender;
  session: Session | null;
  input: T;
  db: PrismaClient;
  now: Date;
  params: Record<string, string>;
}

export interface RouteSpec<T> {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  auth: AuthLevel;
  /** For admin routes: the permission the administrator's role must hold (auth/permissions.ts). */
  permission?: Permission;
  /** "open" = not a commerce operation, so the commerce switch does not apply (accounts, admin, sign-in). Default: gated. */
  commerce?: "gated" | "open";
  /**
   * Rate limits: each is counted once per request that passes every other gate, just before the operation runs, and the
   * first one exceeded refuses it. `address` = the client address, `session` = the signed-in caller, `input` = a key
   * taken from the parsed body (e.g. the email being signed in to).
   */
  rateLimit?: RateLimitRule<T> | readonly RateLimitRule<T>[];
  /**
   * "jobs" = called by the host's scheduler, not a browser: no cookie, no Origin check (there is no CSRF risk without ambient credentials),
   * and instead `Authorization: Bearer <JOBS_SECRET>`. Without a configured secret (32+ characters) the route answers 503, never open.
   */
  internal?: "jobs";
  /** Admin routes only: reachable by an administrator who has not yet set up two-step verification, even when it is required (enrolment, sign-out, own-account reads). */
  allowWithoutMfa?: boolean;
  /** Largest accepted JSON body in bytes. Default 16 KB; only bulk endpoints (the licence import) raise it. */
  maxBodyBytes?: number;
  /** Strict body parser for mutating routes. */
  parse?: (body: unknown) => Result<T>;
  /** The operation, reached only when every gate passes. */
  run?: (ctx: RouteContext<T>) => Promise<Response>;
}

export type RateLimitRule<T> = { name: LimiterName; by: "address" | "session" } | { name: LimiterName; by: "input"; key: (input: T) => string };

const MIN_JOBS_SECRET = 32;

/** null = the caller presented the right secret. Compares digests in constant time. */
export function checkJobsSecret(request: Request, env: Env): Response | null {
  const secret = env.JOBS_SECRET?.trim();
  if (!secret || secret.length < MIN_JOBS_SECRET) return jsonError(503, "jobs_not_configured", "Background jobs are not configured.");
  const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b) ? null : jsonError(401, "unauthorized");
}

export type Handler = (request: Request, ctx?: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>;

/** Catch-all segments arrive as arrays; a handler sees them joined with "/". */
const flattenParams = (p: Record<string, string | string[]>): Record<string, string> => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? v.join("/") : v]));

export function route<T = undefined>(spec: RouteSpec<T>, deps: Partial<ApiDeps> = {}): Handler {
  const resolved = (): ApiDeps => ({ ...defaultDeps(), ...deps });
  return async (request, ctx) => {
    const d = resolved();
    const config = loadConfig(d.env);
    if (request.method !== spec.method) return jsonError(405, "method_not_allowed");
    const mutating = spec.method !== "GET";

    if (spec.internal === "jobs") {
      const denied = checkJobsSecret(request, d.env);
      if (denied) return denied;
    }

    // A browser says when a request was started by ANOTHER SITE (Sec-Fetch-Site: cross-site). Reads were already protected only implicitly
    // (no CORS headers, SameSite cookies); refuse them explicitly too, so one future CORS header or cross-site cookie setting cannot open every
    // read (audit A2). Scheduler calls (internal) and non-browser clients, which send no such header, are unaffected.
    if (!spec.internal && crossSiteRequest(request)) {
      log("warn", "request.cross_site_refused", { path: new URL(request.url).pathname });
      return jsonError(403, "cross_site_not_allowed");
    }

    if (mutating && !spec.internal && !originAllowed(request, config)) {
      // Logged because a NEXT_PUBLIC_SITE_URL that differs from the served host (www vs apex, a preview URL) refuses every write, sign-in included.
      log("warn", "request.origin_refused", { path: new URL(request.url).pathname, origin: (request.headers.get("origin") ?? "none").slice(0, 200), siteUrlSet: config.siteUrl !== null });
      return jsonError(403, "origin_not_allowed");
    }

    // 3-4. authentication, then authorization, both before the body is touched
    const authenticate = d.authenticate ?? ((req, audience) => authenticateRequest(req, audience, { db: d.db, now: d.now, secureCookies: config.secureCookies }));
    const session = await authenticate(request, spec.auth === "admin" ? "admin" : "customer"); // for auth "none" this is optional: lets a signed-in customer use their own cart
    const verdict = authorize(session, spec);
    if (!verdict.ok) return jsonError(verdict.status, verdict.code, verdict.status === 401 ? "Sign in to continue." : "You do not have permission to perform this action.");

    // Where two-step verification is required, an administrator without it can do nothing except enrol (routes that say so).
    if (spec.auth === "admin" && config.adminMfaRequired && session?.kind === "admin" && !session.mfa && !spec.allowWithoutMfa) return jsonError(403, "mfa_required", "Set up two-step verification to continue.");

    let input = undefined as T;
    if (mutating && spec.parse) {
      const body = await readJson(request, spec.maxBodyBytes);
      if (!body.ok) return jsonError(400, "invalid_request", undefined, body.errors);
      const parsed = spec.parse(body.value);
      if (!parsed.ok) return jsonError(400, "invalid_request", undefined, parsed.errors);
      input = parsed.value;
    }

    if (spec.commerce !== "open" && !config.enabled) return jsonError(503, "commerce_disabled", "Ordering is not open.");
    if (!spec.run) return jsonError(501, "not_implemented", "This operation is not available.");
    try {
      const rules: readonly RateLimitRule<T>[] = spec.rateLimit ? ("name" in spec.rateLimit ? [spec.rateLimit] : spec.rateLimit) : [];
      for (const rule of rules) {
        const identity = rule.by === "input" ? `input:${rule.key(input)}` : rule.by === "session" && session ? `${session.kind}:${session.id}` : clientAddress(request, d.env);
        const decision = await consume(await d.db(), rule.name, identity, d.now(), d.env);
        if (!decision.allowed) {
          return rateLimitedResponse(decision.retryAfterSec);
        }
      }
      const response = await spec.run({ request, config, email: d.email, session, input, db: await d.db(), now: d.now(), params: ctx?.params ? flattenParams(await ctx.params) : {} });
      if (mutating && spec.auth === "admin" && response.ok) {
        // The write has committed: a failed cache expiry must not turn it into an error (the cache lapses on its own).
        await d.afterAdminWrite().catch((e: unknown) => log("error", "catalogue.invalidate_failed", { error: e instanceof Error ? e.name : "unknown" }));
      }
      return response;
    } catch (e) {
      return errorResponse(e, `${spec.method} ${new URL(request.url).pathname}`);
    }
  };
}
