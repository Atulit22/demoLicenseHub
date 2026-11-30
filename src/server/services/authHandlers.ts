// The account and administrator API. Same pipeline as the commerce handlers (commerce/http.ts route()): request
// shape -> Origin -> authentication -> authorization -> strict validation -> operation. None of these routes is a
// commerce operation, so they set `commerce: "open"`: signing in, a profile and addresses work while
// COMMERCE_ENABLED=false, and signing in never turns ordering on.
//
//   API (route gates) -> handler -> auth services / repositories -> Prisma -> PostgreSQL
//
// What a response may contain: profile fields, never a password hash, token, session id or another account's id.

import { randomUUID } from "node:crypto";
import { clearedCookie, readSessionToken, sessionCookie } from "../auth/cookies";
import { adminSignIn, adminSignOut, toAdminProfile } from "../auth/admin";
import { changePassword, registerAccount, requestPasswordReset, resendVerification, resetPassword, signIn, signOut, toProfile, verifyEmail } from "../auth/customer";
import { devOutbox } from "../auth/email";
import { devMailTransport } from "../mail/transport";
import { describeUserAgent, resolveSession } from "../auth/session";
import { normalizeEmail, validateName, validatePassword } from "../auth/policy";
import { jsonError, jsonOk, route, type ApiDeps, type Handler, type RouteContext } from "../commerce/http";
import { hashToken } from "../commerce/security";
import { fail, isId, isRecord, ok, parseAddress, type AddressInput, type Result } from "../commerce/validation";
import { findAdminById, findCustomerAuthById, updateOwnProfile } from "../repositories/auth";
import { log } from "../logger";
import { exportCustomerData } from "../repositories/customerExport";
import { mergeAnonymousCart, type MergeOutcome } from "../repositories/cartMerge";
import { addAddress, countAddresses, deleteAddress, getAddress, listAddresses, MAX_ADDRESSES_PER_CUSTOMER, updateAddress, type AddressKind } from "../repositories/customers";

const CART_TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;

/** Fields a client must never be able to set through any account endpoint. Named so a refusal says why. */
const PROTECTED_FIELDS = new Set([
  "id", "customerId", "adminId", "email", "role", "roles", "permissions", "scope", "isAdmin", "admin", "isSuperAdmin", "superAdmin", "staff",
  "status", "accountStatus", "active", "disabled", "suspended", "emailVerified", "emailVerifiedAt", "verified", "isVerified",
  "passwordHash", "passwordChangedAt", "createdAt", "updatedAt", "sessions", "sessionId", "token",
]);

/** Allow-list parser: every key must be allowed; security-sensitive ones are refused by name. */
function strictKeys(body: Record<string, unknown>, allowed: readonly string[]): string[] {
  const errors: string[] = [];
  for (const key of Object.keys(body)) {
    if (allowed.includes(key)) continue;
    errors.push(PROTECTED_FIELDS.has(key) ? `"${key}" is managed by the server and cannot be set` : `unknown field "${key}"`);
  }
  return errors;
}

/** The request id the caller sent (when it looks like one) or a fresh one: it ties an audit row to the request that caused it. */
const correlationOf = (request: Request): string => {
  const given = request.headers.get("x-request-id");
  return given && /^[A-Za-z0-9._-]{8,100}$/.test(given) ? given : randomUUID();
};

const NO_BODY = (body: unknown): Result<undefined> => (isRecord(body) && Object.keys(body).length === 0 ? ok(undefined) : fail("body must be an empty JSON object"));

const PHONE_RE = /^[0-9+().\-\s]{3,30}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;

function ctxOf(ctx: RouteContext<unknown>) {
  return { db: ctx.db, now: ctx.now, email: ctx.email };
}

/** Moves the anonymous cart named by `x-cart-token` (if any) into the customer's own cart. Never fails sign-in or registration: a cart problem is reported, not thrown. */
async function adoptAnonymousCart(ctx: RouteContext<unknown>, customerId: string): Promise<ReturnType<typeof cartSummary>> {
  const token = ctx.request.headers.get("x-cart-token");
  if (!token || !CART_TOKEN_RE.test(token)) return undefined;
  try {
    return cartSummary(await mergeAnonymousCart(ctx.db, customerId, hashToken(token), { commerceEnabled: ctx.config.enabled, now: ctx.now }));
  } catch (e) {
    log("error", "cart.merge_failed", { error: e instanceof Error ? e.name : "unknown" });
    return undefined;
  }
}

const cartSummary = (m: MergeOutcome) => (m.outcome === "none" ? undefined : m.outcome === "currency_conflict" ? { outcome: m.outcome } : { outcome: m.outcome, notes: m.notes, flagged: m.flagged });

const INVALID_CREDENTIALS = () => jsonError(401, "invalid_credentials", "Email or password is incorrect.");

export function buildAuthHandlers(deps: Partial<ApiDeps> = {}) {
  const r = <T = undefined>(spec: Parameters<typeof route<T>>[0]) => route<T>({ commerce: "open", ...spec }, deps);
  const envOf = () => deps.env ?? process.env;

  const profileOf = async (ctx: RouteContext<unknown>) => {
    const customer = ctx.session?.kind === "customer" ? await findCustomerAuthById(ctx.db, ctx.session.id) : null;
    return customer;
  };

  return {
    // ---------- public: register, sign in, sign out, session ----------

    /** POST /api/auth/register { email, name, password }: creates a customer and signs them in. Does not touch commerce. */
    register: r<{ email: string; name: string; password: string }>({
      method: "POST",
      rateLimit: { name: "register", by: "address" },
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        // "website" is a honeypot: the form renders it hidden, so a person never fills it and a form-filling bot usually does (audit S3).
        // Refused with the same generic error as any invalid body, so a bot learns nothing about why.
        const errors = strictKeys(body, ["email", "name", "password", "website"]);
        if (body.website !== undefined && body.website !== null && body.website !== "") return fail("invalid request");
        const email = normalizeEmail(body.email);
        const name = validateName(body.name);
        const password = validatePassword(body.password, { email: email.ok ? email.value : undefined, name: name.ok ? name.value : undefined });
        if (!email.ok) errors.push(...email.errors);
        if (!name.ok) errors.push(...name.errors);
        if (!password.ok) errors.push(...password.errors);
        return errors.length || !email.ok || !name.ok || !password.ok ? fail(...errors) : ok({ email: email.value, name: name.value, password: password.value });
      },
      run: async (ctx) => {
        const out = await registerAccount(ctxOf(ctx), ctx.input);
        if (!out.ok) return jsonError(409, "email_taken", "An account with this email address may already exist. Sign in, or reset your password.");
        const cart = await adoptAnonymousCart(ctx, out.customer.id); // a visitor who fills a basket and then registers keeps it
        const cookie = sessionCookie("customer", out.session.token, out.session.maxAgeSeconds, ctx.config.secureCookies);
        return jsonOk({ customer: toProfile(out.customer), ...(cart ? { cart } : {}) }, 201, [cookie]);
      },
    }),

    /** POST /api/auth/login { email, password }. Header `x-cart-token` (optional) merges that anonymous cart into the account. */
    login: r<{ email: string; password: string }>({
      method: "POST",
      rateLimit: [{ name: "login", by: "address" }, { name: "account", by: "input", key: (i) => `customer:${i.email}` }],
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["email", "password"]);
        const email = normalizeEmail(body.email);
        if (!email.ok) errors.push("email is not valid");
        if (typeof body.password !== "string" || body.password.length === 0 || body.password.length > 1024) errors.push("password is required");
        return errors.length || !email.ok ? fail(...errors) : ok({ email: email.value, password: body.password as string });
      },
      run: async (ctx) => {
        const secure = ctx.config.secureCookies;
        const out = await signIn(ctxOf(ctx), { email: ctx.input.email, password: ctx.input.password, previousToken: readSessionToken(ctx.request, "customer", secure) });
        if (!out.ok) return INVALID_CREDENTIALS();
        const cart = await adoptAnonymousCart(ctx, out.customer.id);
        const cookie = sessionCookie("customer", out.session.token, out.session.maxAgeSeconds, secure);
        return jsonOk({ customer: toProfile(out.customer), ...(cart ? { cart } : {}) }, 200, [cookie]);
      },
    }),

    /** POST /api/auth/logout: revokes the server-side session AND clears the cookie. Idempotent. */
    logout: r({
      method: "POST",
      auth: "none",
      parse: NO_BODY,
      run: async (ctx) => {
        const secure = ctx.config.secureCookies;
        await signOut(ctxOf(ctx), readSessionToken(ctx.request, "customer", secure));
        return jsonOk({ ok: true }, 200, [clearedCookie("customer", secure)]);
      },
    }),

    /** GET /api/auth/session: who am I? Always 200; `customer` / `admin` are null when not signed in. */
    session: r({
      method: "GET",
      auth: "none",
      run: async (ctx) => {
        const customer = await profileOf(ctx);
        const adminToken = readSessionToken(ctx.request, "admin", ctx.config.secureCookies);
        const adminSession = adminToken ? await resolveSession(ctx.db, adminToken, "admin", ctx.now) : null;
        const admin = adminSession ? await findAdminById(ctx.db, adminSession.id) : null;
        return jsonOk({ customer: customer ? toProfile(customer) : null, admin: admin ? toAdminProfile(admin) : null });
      },
    }),

    // ---------- public: email verification and password reset ----------

    /** POST /api/auth/verify-email { token }. POST, not GET: a mail scanner following a link must not spend the token. */
    verifyEmail: r<{ token: unknown }>({
      method: "POST",
      rateLimit: { name: "verifyEmail", by: "address" },
      auth: "none",
      parse: (body) => (isRecord(body) && typeof body.token === "string" && Object.keys(body).length === 1 ? ok({ token: body.token }) : fail('body must be { "token": "..." }')),
      run: async (ctx) => ((await verifyEmail(ctxOf(ctx), ctx.input.token)) ? jsonOk({ verified: true }) : jsonError(400, "invalid_token", "This link is invalid or has expired.")),
    }),

    /** POST /api/auth/resend-verification (signed in). Same 202 whether or not a message was needed. */
    resendVerification: r({
      method: "POST",
      // Per account first: once an account is refused the request stops there and no longer spends the shared per-address budget,
      // so one abusive account cannot use up the allowance of everyone behind the same address.
      rateLimit: [{ name: "resendVerification", by: "session" }, { name: "resendVerificationAddress", by: "address" }],
      auth: "customer",
      parse: NO_BODY,
      run: async (ctx) => {
        await resendVerification(ctxOf(ctx), ctx.session!.id);
        return jsonOk({ status: "accepted" }, 202);
      },
    }),

    /** POST /api/auth/forgot-password { email }: the same 202 for every well-formed address. */
    forgotPassword: r<{ email: string }>({
      method: "POST",
      rateLimit: [{ name: "password", by: "address" }, { name: "account", by: "input", key: (i) => `reset:${i.email}` }],
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["email"]);
        const email = normalizeEmail(body.email);
        if (!email.ok) errors.push(...email.errors);
        return errors.length || !email.ok ? fail(...errors) : ok({ email: email.value });
      },
      run: async (ctx) => {
        await requestPasswordReset(ctxOf(ctx), ctx.input.email);
        return jsonOk({ status: "accepted" }, 202);
      },
    }),

    /** POST /api/auth/reset-password { token, password }: spends the token, changes the password, ends every session. */
    resetPassword: r<{ token: unknown; password: unknown }>({
      method: "POST",
      rateLimit: { name: "password", by: "address" },
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["token", "password"]);
        if (typeof body.token !== "string") errors.push("token is required");
        if (typeof body.password !== "string") errors.push("password is required");
        return errors.length ? fail(...errors) : ok({ token: body.token, password: body.password });
      },
      run: async (ctx) => {
        const out = await resetPassword(ctxOf(ctx), ctx.input);
        if (out.ok) return jsonOk({ reset: true }, 200, [clearedCookie("customer", ctx.config.secureCookies)]);
        if (out.code === "weak_password") return jsonError(400, "invalid_request", undefined, out.errors);
        return jsonError(400, "invalid_token", "This link is invalid or has expired.");
      },
    }),

    // ---------- signed-in customer: profile ----------

    /** GET /api/customer */
    profileGet: r({
      method: "GET",
      auth: "customer",
      run: async (ctx) => {
        const customer = await profileOf(ctx);
        return customer ? jsonOk({ customer: toProfile(customer) }) : jsonError(404, "not_found");
      },
    }),

    /**
     * GET /api/customer/export: everything held about the signed-in customer as a JSON download (repositories/customerExport.ts says what
     * is and is not included; licence keys are not). Own data only (the id comes from the session); rate-limited; never cached.
     */
    dataExportGet: r({
      method: "GET",
      auth: "customer",
      rateLimit: { name: "dataExport", by: "session" },
      run: async ({ session, db, now }) => {
        const data = await exportCustomerData(db, session!.id, now);
        if (!data) return jsonError(404, "not_found");
        log("info", "customer.data_export", { customerId: session!.id });
        return new Response(JSON.stringify(data, null, 2), {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="tresbizz-data-${now.toISOString().slice(0, 10)}.json"`, "Cache-Control": "no-store" },
        });
      },
    }),

    /** PATCH /api/customer { name?, phone?, countryCode? }: nothing else. The id comes from the session, never the body. */
    profilePatch: r<{ name?: string; phone?: string | null; countryCode?: string | null }>({
      method: "PATCH",
      auth: "customer",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["name", "phone", "countryCode"]);
        const patch: { name?: string; phone?: string | null; countryCode?: string | null } = {};
        if (body.name !== undefined) {
          const n = validateName(body.name);
          if (n.ok) patch.name = n.value;
          else errors.push(...n.errors);
        }
        if (body.phone !== undefined) {
          if (body.phone === null || body.phone === "") patch.phone = null;
          else if (typeof body.phone === "string" && PHONE_RE.test(body.phone)) patch.phone = body.phone.trim();
          else errors.push("phone is not valid");
        }
        if (body.countryCode !== undefined) {
          if (body.countryCode === null) patch.countryCode = null;
          else if (typeof body.countryCode === "string" && COUNTRY_RE.test(body.countryCode)) patch.countryCode = body.countryCode;
          else errors.push("countryCode must be an ISO 3166-1 alpha-2 code in capitals");
        }
        if (!errors.length && Object.keys(patch).length === 0) errors.push("nothing to change");
        return errors.length ? fail(...errors) : ok(patch);
      },
      run: async (ctx) => jsonOk({ customer: toProfile(await updateOwnProfile(ctx.db, ctx.session!.id, ctx.input)) }),
    }),

    /** POST /api/customer/password { currentPassword, newPassword }: ends every session and starts a fresh one here. */
    passwordChange: r<{ currentPassword: unknown; newPassword: unknown }>({
      method: "POST",
      rateLimit: { name: "passwordChange", by: "session" },
      auth: "customer",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["currentPassword", "newPassword"]);
        if (typeof body.currentPassword !== "string") errors.push("currentPassword is required");
        if (typeof body.newPassword !== "string") errors.push("newPassword is required");
        return errors.length ? fail(...errors) : ok({ currentPassword: body.currentPassword, newPassword: body.newPassword });
      },
      run: async (ctx) => {
        const out = await changePassword(ctxOf(ctx), ctx.session!.id, ctx.input);
        if (out.ok) return jsonOk({ changed: true }, 200, [sessionCookie("customer", out.session.token, out.session.maxAgeSeconds, ctx.config.secureCookies)]);
        if (out.code === "weak_password") return jsonError(400, "invalid_request", undefined, out.errors);
        if (out.code === "wrong_password") return jsonError(403, "wrong_password", "The current password is incorrect.");
        return jsonError(404, "not_found");
      },
    }),

    // ---------- signed-in customer: addresses ----------

    ...addressHandlers(r),

    // ---------- administrator ----------

    /**
     * POST /api/admin/auth/login { email, password }: administrator sign-in. Separate cookie, short session. Rate limited per address AND per
     * email (its own budget, not the customers'), so rotating addresses cannot brute-force one account. With two-step verification on, the
     * password alone creates NO session: the answer is { mfaRequired, challenge } and POST /api/admin/auth/mfa finishes the sign-in.
     */
    adminLogin: r<{ email: string; password: string }>({
      method: "POST",
      rateLimit: [{ name: "adminLogin", by: "address" }, { name: "adminAccount", by: "input", key: (i) => i.email }],
      auth: "none",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["email", "password"]);
        const email = normalizeEmail(body.email);
        if (!email.ok) errors.push("email is not valid");
        if (typeof body.password !== "string" || body.password.length === 0 || body.password.length > 1024) errors.push("password is required");
        return errors.length || !email.ok ? fail(...errors) : ok({ email: email.value, password: body.password as string });
      },
      run: async (ctx) => {
        const secure = ctx.config.secureCookies;
        const out = await adminSignIn({ db: ctx.db, now: ctx.now }, { email: ctx.input.email, password: ctx.input.password, previousToken: readSessionToken(ctx.request, "admin", secure), userAgent: describeUserAgent(ctx.request.headers.get("user-agent")), correlationId: correlationOf(ctx.request) });
        if (!out.ok) return INVALID_CREDENTIALS();
        if (out.kind === "mfa") return jsonOk({ mfaRequired: true, challenge: out.challenge, expiresAt: out.expiresAt });
        return jsonOk({ admin: toAdminProfile(out.admin) }, 200, [sessionCookie("admin", out.session.token, out.session.maxAgeSeconds, secure)]);
      },
    }),

    /** POST /api/admin/auth/logout */
    adminLogout: r({
      method: "POST",
      auth: "none",
      parse: NO_BODY,
      run: async (ctx) => {
        const secure = ctx.config.secureCookies;
        await adminSignOut({ db: ctx.db, now: ctx.now }, readSessionToken(ctx.request, "admin", secure), correlationOf(ctx.request));
        return jsonOk({ ok: true }, 200, [clearedCookie("admin", secure)]);
      },
    }),

    /** GET /api/admin/me: the signed-in administrator (any known role). */
    adminMe: r({
      method: "GET",
      auth: "admin",
      allowWithoutMfa: true,
      run: async (ctx) => {
        const admin = await findAdminById(ctx.db, ctx.session!.id);
        return admin ? jsonOk({ admin: toAdminProfile(admin) }) : jsonError(404, "not_found");
      },
    }),

    /**
     * Everything else under /api/admin/*: authenticated and authorized first, THEN "not found". A future admin route
     * that is forgotten here is still closed to anonymous callers and to customers.
     */
    adminFallback: (["GET", "POST", "PATCH", "DELETE"] as const).map((method) =>
      r({ method, auth: "admin", run: async () => jsonError(404, "not_found") }),
    ) as Handler[],

    /** GET /api/dev/outbox: DEVELOPMENT ONLY. Lists emailed verification/reset tokens held in memory. 404 everywhere else. */
    devOutbox: r({
      method: "GET",
      auth: "none",
      run: async () => (envOf().NODE_ENV === "development" ? jsonOk({ sent: devOutbox().sent, mail: devMailTransport().sent }) : jsonError(404, "not_found")),
    }),
  };
}

// ---------- addresses ----------

const ADDRESS_KEYS = ["name", "company", "line1", "line2", "city", "region", "postalCode", "countryCode", "vatId"] as const;
const isKind = (v: unknown): v is AddressKind => v === "billing" || v === "shipping";
const addressView = (a: { id: string; kind: AddressKind; isDefault: boolean } & AddressInput) => ({ id: a.id, kind: a.kind, isDefault: a.isDefault, name: a.name, company: a.company, line1: a.line1, line2: a.line2, city: a.city, region: a.region, postalCode: a.postalCode, countryCode: a.countryCode, vatId: a.vatId });

function addressHandlers(r: <T = undefined>(spec: Parameters<typeof route<T>>[0]) => Handler) {
  return {
    /** GET /api/customer/addresses: the signed-in customer's own addresses only. */
    addressesGet: r({
      method: "GET",
      auth: "customer",
      run: async (ctx) => jsonOk({ addresses: (await listAddresses(ctx.db, ctx.session!.id)).map(addressView) }),
    }),

    /** POST /api/customer/addresses { kind, isDefault?, ...address }. The owner is the session's customer, whatever the body says. */
    addressesPost: r<{ kind: AddressKind; isDefault: boolean; address: AddressInput }>({
      method: "POST",
      auth: "customer",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const { kind, isDefault, ...fields } = body;
        const errors: string[] = [];
        if (!isKind(kind)) errors.push("kind must be billing or shipping");
        if (isDefault !== undefined && typeof isDefault !== "boolean") errors.push("isDefault must be true or false");
        const address = parseAddress(fields);
        if (!address.ok) errors.push(...address.errors);
        return errors.length || !address.ok || !isKind(kind) ? fail(...errors) : ok({ kind, isDefault: isDefault === true, address: address.value });
      },
      run: async (ctx) => {
        if ((await countAddresses(ctx.db, ctx.session!.id)) >= MAX_ADDRESSES_PER_CUSTOMER) return jsonError(422, "address_limit", `You can save up to ${MAX_ADDRESSES_PER_CUSTOMER} addresses.`);
        return jsonOk({ address: addressView(await addAddress(ctx.db, ctx.session!.id, ctx.input.kind, ctx.input.address, ctx.input.isDefault)) }, 201);
      },
    }),

    /** PATCH /api/customer/addresses/<id>: only the owner's address; anything else is 404. */
    addressPatch: r<{ kind?: AddressKind; isDefault?: boolean; fields: Record<string, unknown> }>({
      method: "PATCH",
      auth: "customer",
      parse: (body) => {
        if (!isRecord(body)) return fail("body must be a JSON object");
        const errors = strictKeys(body, ["kind", "isDefault", ...ADDRESS_KEYS]);
        if (body.kind !== undefined && !isKind(body.kind)) errors.push("kind must be billing or shipping");
        if (body.isDefault !== undefined && typeof body.isDefault !== "boolean") errors.push("isDefault must be true or false");
        const fields = Object.fromEntries(ADDRESS_KEYS.filter((k) => k in body).map((k) => [k, body[k]]));
        if (!errors.length && Object.keys(fields).length === 0 && body.kind === undefined && body.isDefault === undefined) errors.push("nothing to change");
        return errors.length ? fail(...errors) : ok({ kind: body.kind as AddressKind | undefined, isDefault: body.isDefault as boolean | undefined, fields });
      },
      run: async (ctx) => {
        const id = ctx.params.id;
        if (!isId(id)) return jsonError(404, "not_found");
        const current = await getAddress(ctx.db, ctx.session!.id, id);
        if (!current) return jsonError(404, "not_found");
        const merged = parseAddress({ ...Object.fromEntries(ADDRESS_KEYS.map((k) => [k, current[k]])), ...ctx.input.fields });
        if (!merged.ok) return jsonError(400, "invalid_request", undefined, merged.errors);
        const updated = await updateAddress(ctx.db, ctx.session!.id, id, { ...merged.value, ...(ctx.input.kind ? { kind: ctx.input.kind } : {}), ...(ctx.input.isDefault !== undefined ? { isDefault: ctx.input.isDefault } : {}) });
        return updated ? jsonOk({ address: addressView(updated) }) : jsonError(404, "not_found");
      },
    }),

    /** DELETE /api/customer/addresses/<id> */
    addressDelete: r({
      method: "DELETE",
      auth: "customer",
      run: async (ctx) => {
        const id = ctx.params.id;
        if (!isId(id)) return jsonError(404, "not_found");
        return (await deleteAddress(ctx.db, ctx.session!.id, id)) ? jsonOk({ deleted: true }) : jsonError(404, "not_found");
      },
    }),
  };
}

export type AuthHandlers = ReturnType<typeof buildAuthHandlers>;
