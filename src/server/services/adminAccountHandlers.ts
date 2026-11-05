// The administrator account API: forgotten password, invitation acceptance, the second sign-in step, and the signed-in administrator's
// own security (password, two-step verification, sessions). Same pipeline as every other route (commerce/http.ts route()):
// method -> Origin -> authentication -> authorization -> strict validation -> rate limit -> operation. None is a commerce operation.
//
// Public (no session):    POST /api/admin/auth/mfa | forgot-password | reset-password | accept-invite
// Signed-in administrator: /api/admin/me/password | security | sessions[/<id>] | sessions/revoke-others | mfa/{setup,enable,disable,recovery-codes}
//
// Signed-in responses are `{ data }` like the rest of the admin API. A response never contains a password, a token, a session
// token or its hash, or another account's data. The only secrets that ever leave are the ones a person must see exactly once and
// only after proving who they are: the authenticator setup secret and the recovery codes.

import { randomUUID } from "node:crypto";
import { clearedCookie, readSessionToken, sessionCookie } from "../auth/cookies";
import { acceptAdminInvitation, changeOwnPassword, completeMfaLogin, confirmMfaEnrolment, disableOwnMfa, listMySessions, mySecurity, regenerateRecoveryCodes, requestAdminPasswordReset, resetAdminPassword, startMfaEnrolment, type AccountCtx, type ProtectedOutcome } from "../auth/adminAccount";
import { toAdminProfile } from "../auth/admin";
import { describeUserAgent } from "../auth/session";
import { normalizeEmail } from "../auth/policy";
import { jsonError, jsonOk, route, type ApiDeps, type Handler, type RouteContext } from "../commerce/http";
import { fail, isId, isRecord, ok, type Result } from "../commerce/validation";
import type { AuditActor } from "../repositories/adminAudit";
import { revokeOtherOwnSessions, revokeOwnSession } from "../repositories/adminLifecycle";
import { findAdminById } from "../repositories/auth";

const NO_BODY = (body: unknown): Result<undefined> => (isRecord(body) && Object.keys(body).length === 0 ? ok(undefined) : fail("body must be an empty JSON object"));

function onlyKeys(body: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `unknown field "${k}"`);
}

/** The second factor of a request: exactly one of `code` (authenticator) or `recoveryCode`. */
interface FactorInput {
  code?: string;
  recoveryCode?: string;
}
function factorOf(body: Record<string, unknown>, errors: string[]): FactorInput {
  const hasCode = body.code !== undefined;
  const hasRecovery = body.recoveryCode !== undefined;
  if (hasCode === hasRecovery) errors.push("provide either code or recoveryCode");
  if (hasCode && (typeof body.code !== "string" || body.code.length > 20)) errors.push("code is not valid");
  if (hasRecovery && (typeof body.recoveryCode !== "string" || body.recoveryCode.length > 40)) errors.push("recoveryCode is not valid");
  return { ...(hasCode && typeof body.code === "string" ? { code: body.code } : {}), ...(hasRecovery && typeof body.recoveryCode === "string" ? { recoveryCode: body.recoveryCode } : {}) };
}

const passwordField = (body: Record<string, unknown>, key: string, errors: string[]): string => {
  const v = body[key];
  if (typeof v !== "string" || v.length === 0 || v.length > 1024) {
    errors.push(`${key} is required`);
    return "";
  }
  return v;
};

const TOKEN_ERROR = () => jsonError(400, "invalid_token", "This link is invalid or has expired.");
const rateLimited = (retryAfterSec: number) => Response.json({ error: { code: "rate_limited", message: "Too many attempts. Please wait and try again." } }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(retryAfterSec) } });

export function buildAdminAccountHandlers(deps: Partial<ApiDeps> = {}) {
  const r = <T = undefined>(spec: Parameters<typeof route<T>>[0]) => route<T>({ commerce: "open", ...spec }, deps);
  const envOf = () => deps.env ?? process.env;

  const accountCtx = (c: RouteContext<unknown>): AccountCtx => ({ db: c.db, now: c.now, email: c.email, env: envOf(), masterKey: c.config.encryptionKey, siteUrl: c.config.siteUrl, mfaRequired: c.config.adminMfaRequired });
  const correlation = (c: RouteContext<unknown>) => {
    const given = c.request.headers.get("x-request-id");
    return given && /^[A-Za-z0-9._-]{8,100}$/.test(given) ? given : randomUUID();
  };
  const uaOf = (c: RouteContext<unknown>) => describeUserAgent(c.request.headers.get("user-agent"));
  const actorFor = async (c: RouteContext<unknown>): Promise<AuditActor | null> => {
    const a = await findAdminById(c.db, c.session!.id);
    return a && a.status === "active" ? { adminId: a.id, adminEmail: a.email, correlationId: correlation(c) } : null;
  };
  const body = (data: unknown, status = 200, cookies: readonly string[] = []) => jsonOk({ data }, status, cookies);

  return {
    // ---------- public ----------

    /** POST /api/admin/auth/mfa { challenge, code | recoveryCode }: the second sign-in step. Creates the session only now. */
    adminMfaLogin: r<{ challenge: string } & FactorInput>({
      method: "POST",
      auth: "none",
      rateLimit: { name: "adminMfa", by: "address" },
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["challenge", "code", "recoveryCode"]);
        if (typeof b.challenge !== "string" || b.challenge.length > 200) errors.push("challenge is required");
        const factor = factorOf(b, errors);
        return errors.length ? fail(...errors) : ok({ challenge: b.challenge as string, ...factor });
      },
      run: async (c) => {
        const secure = c.config.secureCookies;
        const out = await completeMfaLogin(accountCtx(c), { ...c.input, previousToken: readSessionToken(c.request, "admin", secure), userAgent: uaOf(c), correlationId: correlation(c) });
        if (!out.ok) {
          if (out.code === "rate_limited") return rateLimited(out.retryAfterSec);
          if (out.code === "unavailable") return jsonError(503, "mfa_unavailable", "Two-step verification cannot be checked right now. Use a recovery code or contact a super administrator.");
          return out.code === "invalid_challenge" ? jsonError(401, "invalid_challenge", "This sign-in has expired. Enter your password again.") : jsonError(401, "invalid_code", "That code is not correct.");
        }
        return jsonOk({ admin: toAdminProfile(out.admin), ...(out.method === "recovery" ? { recoveryCodeUsed: true, codesRemaining: out.codesRemaining } : {}) }, 200, [sessionCookie("admin", out.session.token, out.session.maxAgeSeconds, secure)]);
      },
    }),

    /** POST /api/admin/auth/forgot-password { email }: the same 202 for every well-formed address. */
    adminForgotPassword: r<{ email: string }>({
      method: "POST",
      auth: "none",
      rateLimit: [{ name: "adminReset", by: "address" }, { name: "adminReset", by: "input", key: (i) => i.email }],
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["email"]);
        const email = normalizeEmail(b.email);
        if (!email.ok) errors.push(...email.errors);
        return errors.length || !email.ok ? fail(...errors) : ok({ email: email.value });
      },
      run: async (c) => {
        await requestAdminPasswordReset(accountCtx(c), c.input.email);
        return jsonOk({ status: "accepted" }, 202);
      },
    }),

    /** POST /api/admin/auth/reset-password { token, password }: spends the token, sets the password, ends every session. */
    adminResetPassword: r<{ token: string; password: string }>({
      method: "POST",
      auth: "none",
      rateLimit: { name: "adminReset", by: "address" },
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["token", "password"]);
        const token = typeof b.token === "string" && b.token.length <= 200 ? b.token : (errors.push("token is required"), "");
        const password = passwordField(b, "password", errors);
        return errors.length ? fail(...errors) : ok({ token, password });
      },
      run: async (c) => {
        const out = await resetAdminPassword(accountCtx(c), c.input);
        if (out.ok) return jsonOk({ reset: true }, 200, [clearedCookie("admin", c.config.secureCookies)]);
        return out.code === "weak_password" ? jsonError(400, "invalid_request", undefined, out.errors) : TOKEN_ERROR();
      },
    }),

    /** POST /api/admin/auth/accept-invite { token, password }: the invitee sets their own password. Not signed in afterwards. */
    adminAcceptInvite: r<{ token: string; password: string }>({
      method: "POST",
      auth: "none",
      rateLimit: { name: "adminReset", by: "address" },
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["token", "password"]);
        const token = typeof b.token === "string" && b.token.length <= 200 ? b.token : (errors.push("token is required"), "");
        const password = passwordField(b, "password", errors);
        return errors.length ? fail(...errors) : ok({ token, password });
      },
      run: async (c) => {
        const out = await acceptAdminInvitation(accountCtx(c), { ...c.input, correlationId: correlation(c) });
        if (out.ok) return jsonOk({ accepted: true }, 201);
        if (out.code === "weak_password") return jsonError(400, "invalid_request", undefined, out.errors);
        return TOKEN_ERROR(); // an address that became an administrator meanwhile looks like any other dead link
      },
    }),

    // ---------- signed-in administrator: own security ----------

    /** GET /api/admin/me/security: two-step state and the administrator's own live sessions (no tokens). */
    securityGet: r({
      method: "GET",
      auth: "admin",
      allowWithoutMfa: true,
      run: async (c) => {
        const admin = await findAdminById(c.db, c.session!.id);
        if (!admin) return jsonError(404, "not_found");
        const ctx = accountCtx(c);
        const sessions = await listMySessions(ctx, admin.id);
        return body({
          admin: toAdminProfile(admin),
          security: await mySecurity(ctx, admin.id),
          sessions: sessions.map((s) => ({ id: s.id, current: s.id === c.session!.sessionId, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, expiresAt: s.expiresAt, device: s.userAgent ?? "Unknown browser" })),
        });
      },
    }),

    /** POST /api/admin/me/password { currentPassword, newPassword }: ends every session and starts a fresh one here. */
    passwordChange: r<{ currentPassword: string; newPassword: string }>({
      method: "POST",
      auth: "admin",
      allowWithoutMfa: true,
      rateLimit: { name: "adminSecurity", by: "session" },
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["currentPassword", "newPassword", "confirmPassword"]);
        const currentPassword = passwordField(b, "currentPassword", errors);
        const newPassword = passwordField(b, "newPassword", errors);
        if (b.confirmPassword !== undefined && b.confirmPassword !== newPassword) errors.push("the new password and its confirmation do not match");
        return errors.length ? fail(...errors) : ok({ currentPassword, newPassword });
      },
      run: async (c) => {
        const out = await changeOwnPassword(accountCtx(c), c.session!.id, { ...c.input, correlationId: correlation(c), userAgent: uaOf(c) });
        if (out.ok) return body({ changed: true }, 200, [sessionCookie("admin", out.session.token, out.session.maxAgeSeconds, c.config.secureCookies)]);
        if (out.code === "weak_password") return jsonError(400, "invalid_request", undefined, out.errors);
        if (out.code === "wrong_password") return jsonError(403, "wrong_password", "The current password is incorrect.");
        return jsonError(404, "not_found");
      },
    }),

    /** DELETE /api/admin/me/sessions/<id>: ends one of the administrator's OWN other sessions. */
    sessionRevoke: r({
      method: "DELETE",
      auth: "admin",
      allowWithoutMfa: true,
      rateLimit: { name: "adminSecurity", by: "session" },
      run: async (c) => {
        const id = c.params.id;
        if (!isId(id)) return jsonError(404, "not_found");
        if (id === c.session!.sessionId) return jsonError(409, "current_session", "This is the session you are using. Sign out instead.");
        const actor = await actorFor(c);
        if (!actor) return jsonError(403, "forbidden");
        return (await revokeOwnSession(c.db, actor, id, c.now)) ? body({ revoked: true }) : jsonError(404, "not_found"); // someone else's session is simply "not found"
      },
    }),

    /** POST /api/admin/me/sessions/revoke-others: every session except this one. */
    sessionsRevokeOthers: r({
      method: "POST",
      auth: "admin",
      allowWithoutMfa: true,
      rateLimit: { name: "adminSecurity", by: "session" },
      parse: NO_BODY,
      run: async (c) => {
        const actor = await actorFor(c);
        if (!actor || !c.session!.sessionId) return jsonError(403, "forbidden");
        return body({ revoked: await revokeOtherOwnSessions(c.db, actor, c.session!.sessionId, c.now) });
      },
    }),

    // ---------- signed-in administrator: two-step verification ----------

    /** POST /api/admin/me/mfa/setup: a new pending secret, its QR code and otpauth URI. Protects nothing until /enable. */
    mfaSetup: r({
      method: "POST",
      auth: "admin",
      allowWithoutMfa: true,
      rateLimit: { name: "adminSecurity", by: "session" },
      parse: NO_BODY,
      run: async (c) => {
        const out = await startMfaEnrolment(accountCtx(c), c.session!.id);
        if (out.ok) return body({ secret: out.secret, otpauthUri: out.otpauthUri, qr: out.qr });
        if (out.code === "already_enabled") return jsonError(409, "mfa_already_enabled", "Two-step verification is already on.");
        if (out.code === "unavailable") return jsonError(503, "mfa_unavailable", "Two-step verification cannot be set up until ENCRYPTION_KEY is configured on the server.");
        return jsonError(404, "not_found");
      },
    }),

    /** POST /api/admin/me/mfa/enable { code }: proves the authenticator works, switches it on, returns the recovery codes ONCE. */
    mfaEnable: r<{ code: string }>({
      method: "POST",
      auth: "admin",
      allowWithoutMfa: true,
      rateLimit: [{ name: "adminSecurity", by: "session" }, { name: "adminMfa", by: "session" }],
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["code"]);
        if (typeof b.code !== "string" || b.code.length > 20) errors.push("code is required");
        return errors.length ? fail(...errors) : ok({ code: b.code as string });
      },
      run: async (c) => {
        const out = await confirmMfaEnrolment(accountCtx(c), c.session!.id, { code: c.input.code, keepSessionId: c.session!.sessionId, correlationId: correlation(c) });
        if (out.ok) return body({ enabled: true, recoveryCodes: out.recoveryCodes });
        if (out.code === "invalid_code") return jsonError(400, "invalid_code", "That code is not correct. Check the time on your phone and try the next code.");
        if (out.code === "not_started") return jsonError(409, "mfa_not_started", "Start the setup first.");
        if (out.code === "unavailable") return jsonError(503, "mfa_unavailable", "Two-step verification is not available on this server.");
        return jsonError(404, "not_found");
      },
    }),

    /** POST /api/admin/me/mfa/disable { password, code | recoveryCode }: refused while the deployment requires two-step verification. */
    mfaDisable: r<{ password: string } & FactorInput>({
      method: "POST",
      auth: "admin",
      rateLimit: { name: "adminSecurity", by: "session" },
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["password", "code", "recoveryCode"]);
        const password = passwordField(b, "password", errors);
        const factor = factorOf(b, errors);
        return errors.length ? fail(...errors) : ok({ password, ...factor });
      },
      run: async (c) => protectedResponse(await disableOwnMfa(accountCtx(c), c.session!.id, { ...c.input, keepSessionId: c.session!.sessionId, correlationId: correlation(c) }), (o) => body({ disabled: true, ...o })),
    }),

    /** POST /api/admin/me/mfa/recovery-codes { password, code | recoveryCode }: replaces the set; the new codes are shown ONCE. */
    recoveryCodesRegenerate: r<{ password: string } & FactorInput>({
      method: "POST",
      auth: "admin",
      rateLimit: { name: "adminSecurity", by: "session" },
      parse: (b) => {
        if (!isRecord(b)) return fail("body must be a JSON object");
        const errors = onlyKeys(b, ["password", "code", "recoveryCode"]);
        const password = passwordField(b, "password", errors);
        const factor = factorOf(b, errors);
        return errors.length ? fail(...errors) : ok({ password, ...factor });
      },
      run: async (c) => protectedResponse(await regenerateRecoveryCodes(accountCtx(c), c.session!.id, { ...c.input, correlationId: correlation(c) }), (o) => body({ recoveryCodes: o.recoveryCodes })),
    }),
  };
}

function protectedResponse<T extends object>(out: ProtectedOutcome<T>, success: (o: { ok: true } & T) => Response): Response {
  if (out.ok) return success(out);
  switch (out.code) {
    case "rate_limited":
      return rateLimited(out.retryAfterSec);
    case "wrong_password":
      return jsonError(403, "wrong_password", "The password is incorrect.");
    case "invalid_code":
      return jsonError(403, "invalid_code", "That code is not correct.");
    case "required_by_policy":
      return jsonError(409, "mfa_required_by_policy", "Two-step verification is required for administrators and cannot be switched off.");
    case "not_enabled":
      return jsonError(409, "mfa_not_enabled", "Two-step verification is not on.");
    case "unavailable":
      return jsonError(503, "mfa_unavailable", "Two-step verification cannot be checked right now. Use a recovery code.");
    default:
      return jsonError(404, "not_found");
  }
}

export type AdminAccountHandlers = ReturnType<typeof buildAdminAccountHandlers>;
export type { Handler };
