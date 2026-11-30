// Administrator accounts. There is NO public way to create one: the only entry points are `createAdminAccount`
// below, called by scripts/create-admin.ts (an operator at a terminal with database access), and tests.
// An administrator signs in at its own endpoint, gets its own cookie and a short session, and is a separate
// identity from any customer: the same email may exist in both tables and the two never mix.

import type { PrismaClient } from "../db/prisma";
import { hashToken, newSessionToken } from "../commerce/security";
import { AdminError, changeAdminRole, findAdminByEmail, insertAdmin, revokeSessionsOf, setAdminStatus, type AdminAuthRecord } from "../repositories/auth";
import { createLoginChallenge, endAdminSessionWithAudit, recordFailedAdminLogin, signInWithAudit } from "../repositories/adminLifecycle";
import { log } from "../logger";
import { checkPassword, hashNewPassword } from "./password";
import { isAdminRole, permissionsOf } from "./permissions";
import { normalizeEmail, validateName, validatePassword } from "./policy";
import { endSession, issueSession, type IssuedSession } from "./session";
import type { AdminRole, Permission } from "./types";

export interface AdminCtx {
  db: PrismaClient;
  now: Date;
}

/** What the API may say about an administrator. */
export interface AdminProfile {
  email: string;
  name: string;
  role: AdminRole;
  permissions: readonly Permission[];
  /** Two-step verification is on for this account. */
  mfaEnabled: boolean;
}
export const toAdminProfile = (a: Pick<AdminAuthRecord, "email" | "name" | "role"> & Partial<Pick<AdminAuthRecord, "mfaEnabledAt">>): AdminProfile => ({ email: a.email, name: a.name, role: a.role, permissions: permissionsOf(a.role), mfaEnabled: Boolean(a.mfaEnabledAt) });

export type CreatedAdmin = { ok: true; admin: AdminAuthRecord } | { ok: false; errors: string[] } | { ok: false; errors: string[]; duplicate: true };

/** Validates and creates an administrator. The password is hashed here and never returned. */
export async function createAdminAccount(ctx: AdminCtx, input: { email: unknown; name: unknown; password: unknown; role: unknown }): Promise<CreatedAdmin> {
  const email = normalizeEmail(input.email);
  const name = validateName(input.name);
  const errors: string[] = [];
  if (!email.ok) errors.push(...email.errors);
  if (!name.ok) errors.push(...name.errors);
  if (!isAdminRole(input.role)) errors.push("role must be admin or super_admin");
  const password = validatePassword(input.password, { email: email.ok ? email.value : undefined, name: name.ok ? name.value : undefined });
  if (!password.ok) errors.push(...password.errors);
  if (errors.length || !email.ok || !name.ok || !password.ok || !isAdminRole(input.role)) return { ok: false, errors };
  try {
    return { ok: true, admin: await insertAdmin(ctx.db, { email: email.value, name: name.value, passwordHash: await hashNewPassword(password.value), role: input.role, now: ctx.now }) };
  } catch (e) {
    if (e instanceof AdminError && e.code === "email_taken") return { ok: false, errors: ["an administrator with that email already exists"], duplicate: true };
    throw e;
  }
}

/** How long a password-verified sign-in may wait for the second factor. */
export const MFA_CHALLENGE_TTL_MS = 5 * 60_000;

/**
 * Either a signed-in session, or (when the account has two-step verification on) a one-time challenge that must be answered with
 * a code before any session exists. The password step alone never produces a session for such an account.
 */
export type AdminSignedIn =
  | { ok: true; kind: "session"; admin: AdminAuthRecord; session: IssuedSession }
  | { ok: true; kind: "mfa"; admin: AdminAuthRecord; challenge: string; expiresAt: Date }
  | { ok: false };

export async function adminSignIn(ctx: AdminCtx, input: { email: string; password: unknown; previousToken?: string | null; userAgent?: string | null; correlationId?: string | null }): Promise<AdminSignedIn> {
  const admin = await findAdminByEmail(ctx.db, input.email);
  const check = await checkPassword(input.password, admin?.passwordHash);
  if (!admin || !check.ok || admin.status !== "active") {
    // The caller answers every refusal identically. For an administrator that exists the refusal is also written to the audit log (an
    // unknown address has nobody to attribute it to: it is logged without the address). Neither write can change the answer.
    if (admin) {
      const reason = !check.ok ? "wrong_password" : "account_disabled";
      log("warn", "admin.login.failed", { adminId: admin.id, reason });
      await recordFailedAdminLogin(ctx.db, { adminId: admin.id, adminEmail: admin.email, correlationId: input.correlationId ?? null }, reason, input.userAgent);
    } else {
      log("warn", "admin.login.failed", { reason: "unknown_account" });
    }
    return { ok: false };
  }
  if (admin.mfaEnabledAt) {
    const { token, hash } = newSessionToken();
    const expiresAt = new Date(ctx.now.getTime() + MFA_CHALLENGE_TTL_MS);
    await createLoginChallenge(ctx.db, { adminId: admin.id, tokenHash: hash, expiresAt, now: ctx.now });
    return { ok: true, kind: "mfa", admin, challenge: token, expiresAt };
  }
  if (input.previousToken) await endSession(ctx.db, input.previousToken, ctx.now);
  const session = await signInWithAudit(ctx.db, { adminId: admin.id, adminEmail: admin.email, correlationId: input.correlationId ?? null }, "password", input.userAgent, (tx) => issueSession(tx, "admin", admin.id, ctx.now, input.userAgent));
  return { ok: true, kind: "session", admin, session };
}

/** Ends the session behind the cookie and records the sign-out (only when a live administrator session was actually ended). */
export async function adminSignOut(ctx: AdminCtx, token: string | null, correlationId: string | null = null): Promise<void> {
  if (token) await endAdminSessionWithAudit(ctx.db, hashToken(token), correlationId, ctx.now);
}

/** Changing a role ends that administrator's sessions: they sign in again under the new role. */
export const setRole = (ctx: AdminCtx, adminId: string, role: AdminRole): Promise<void> => changeAdminRole(ctx.db, adminId, role, ctx.now);
export const setStatus = (ctx: AdminCtx, adminId: string, status: "active" | "disabled"): Promise<void> => setAdminStatus(ctx.db, adminId, status, ctx.now);
export const signOutAdminEverywhere = (ctx: AdminCtx, adminId: string): Promise<number> => revokeSessionsOf(ctx.db, { adminId }, ctx.now);
