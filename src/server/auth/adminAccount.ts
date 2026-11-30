// The administrator account lifecycle beyond sign-in: change password, forgotten password, two-step verification, invitations and the
// administrator's own sessions. Each function is a use case over repositories; services/adminAccountHandlers.ts only validates the
// request and maps outcomes to responses. Mirrors auth/customer.ts for the parts they share (tokens, sessions, no enumeration).
//
// Security properties, each covered by a test in services/adminLifecycle.integration.ts:
//   - reset, invitation and challenge tokens are 256-bit random, stored only as SHA-256, expire, and are spent by one atomic UPDATE
//   - a password is checked against the policy BEFORE a token is spent, so a typo does not burn the link
//   - requesting a reset says nothing about whether an address belongs to an administrator
//   - changing or resetting a password ends EVERY session; the browser that changed it gets a brand-new one (no session fixation)
//   - a reset never switches two-step verification off; only the owner (with proof) or a super administrator can do that, audited
//   - with two-step verification on, the password alone never creates a session: a one-time challenge must be answered with a TOTP code
//     or a recovery code, every guess is counted, and a TOTP code works once (replay refused)
//   - nothing secret is logged, audited or returned except where a person must see it exactly once (recovery codes, the setup secret,
//     a manual invitation link)

import { newSessionToken, hashToken } from "../commerce/security";
import type { PrismaClient } from "../db/prisma";
import { consume, type LimiterName } from "../rateLimit";
import { errorFields, log } from "../logger";
import { findAdminByEmail, findAdminById } from "../repositories/auth";
import * as lc from "../repositories/adminLifecycle";
import type { AuditActor } from "../repositories/adminAudit";
import type { EmailSender } from "./email";
import { looksLikeToken } from "./customer";
import { hashRecoveryCode, newRecoveryCodes, newTotpSecret, normaliseRecoveryCode, openSecret, otpauthUri, qrDataUri, sealSecret, verifyTotp } from "./mfa";
import { checkPassword, hashNewPassword } from "./password";
import { normalizeEmail, validateName, validatePassword } from "./policy";
import { endSession, issueSession, SESSION_POLICY, type IssuedSession } from "./session";
import type { AdminRole } from "./types";

export const ADMIN_RESET_TTL_MS = 30 * 60_000;
export const ADMIN_INVITATION_TTL_MS = 3 * 24 * 3600_000;

export interface AccountCtx {
  db: PrismaClient;
  now: Date;
  email: EmailSender;
  env: Record<string, string | undefined>;
  /** ENCRYPTION_KEY, or null when it is not configured (two-step verification then cannot be set up or verified by code). */
  masterKey: Buffer | null;
  siteUrl: string | null;
  /** Whether two-step verification is mandatory (config.adminMfaRequired). */
  mfaRequired: boolean;
}

const actorOf = (admin: { id: string; email: string }, correlationId: string | null = null): AuditActor => ({ adminId: admin.id, adminEmail: admin.email, correlationId });

// ---------- change password (signed in) ----------

export type PasswordChangeOutcome =
  | { ok: true; session: IssuedSession }
  | { ok: false; code: "wrong_password" | "not_found" }
  | { ok: false; code: "weak_password"; errors: string[] };

/** Verifies the current password, sets the new one, ends ALL sessions and starts a fresh one for this browser. */
export async function changeOwnPassword(ctx: AccountCtx, adminId: string, input: { currentPassword: unknown; newPassword: unknown; correlationId?: string | null; userAgent?: string | null }): Promise<PasswordChangeOutcome> {
  const admin = await findAdminById(ctx.db, adminId);
  if (!admin || admin.status !== "active") return { ok: false, code: "not_found" };
  const current = await checkPassword(input.currentPassword, admin.passwordHash);
  if (!current.ok) return { ok: false, code: "wrong_password" };
  const policy = validatePassword(input.newPassword, { email: admin.email, name: admin.name });
  if (!policy.ok) return { ok: false, code: "weak_password", errors: policy.errors };
  if (policy.value === input.currentPassword) return { ok: false, code: "weak_password", errors: ["new password must be different from the current one"] };
  await lc.changeAdminPassword(ctx.db, actorOf(admin, input.correlationId ?? null), await hashNewPassword(policy.value), ctx.now);
  return { ok: true, session: await issueSession(ctx.db, "admin", admin.id, ctx.now, input.userAgent) };
}

// ---------- forgotten password ----------

/** Always resolves the same way. A message is produced only if the address belongs to an active administrator. */
export async function requestAdminPasswordReset(ctx: AccountCtx, email: string): Promise<void> {
  const admin = await findAdminByEmail(ctx.db, email);
  if (!admin || admin.status !== "active") return;
  const { token, hash } = newSessionToken();
  const expiresAt = new Date(ctx.now.getTime() + ADMIN_RESET_TTL_MS);
  await lc.storeAdminResetToken(ctx.db, { adminId: admin.id, tokenHash: hash, expiresAt, now: ctx.now });
  try {
    await ctx.email.sendAdminPasswordResetEmail({ to: admin.email, name: admin.name, token, expiresAt });
  } catch (e) {
    log("error", "auth.email_failed", { type: "admin_password_reset", ...errorFields(e) }); // a mail failure never fails the request or leaks the token
  }
}

export type AdminResetOutcome = { ok: true } | { ok: false; code: "invalid_token" } | { ok: false; code: "weak_password"; errors: string[] };

export async function resetAdminPassword(ctx: AccountCtx, input: { token: unknown; password: unknown }): Promise<AdminResetOutcome> {
  if (!looksLikeToken(input.token)) return { ok: false, code: "invalid_token" };
  const tokenHash = hashToken(input.token);
  if (!(await lc.adminResetTokenIsLive(ctx.db, tokenHash, ctx.now))) return { ok: false, code: "invalid_token" };
  const policy = validatePassword(input.password); // before spending the token: a too-short password must not burn the link
  if (!policy.ok) return { ok: false, code: "weak_password", errors: policy.errors };
  const passwordHash = await hashNewPassword(policy.value);
  return (await lc.resetAdminPasswordWithToken(ctx.db, { tokenHash, passwordHash, now: ctx.now })) ? { ok: true } : { ok: false, code: "invalid_token" };
}

// ---------- the second factor ----------

export type SecondFactor = { code?: unknown; recoveryCode?: unknown };
type FactorResult = { ok: true; method: "totp" | "recovery"; codesRemaining?: number } | { ok: false; reason: "invalid" | "unavailable" };

/**
 * Checks ONE second-factor value for an administrator who has two-step verification on. A TOTP code is accepted once per time-step;
 * a recovery code is spent. The caller has already rate-limited the attempt.
 */
async function verifySecondFactor(ctx: AccountCtx, adminId: string, input: SecondFactor): Promise<FactorResult> {
  const state = await lc.getMfaState(ctx.db, adminId);
  if (!state?.enabledAt) return { ok: false, reason: "invalid" };
  if (input.code !== undefined) {
    if (!ctx.masterKey || !state.secretCiphertext) return { ok: false, reason: "unavailable" };
    let secret: string;
    try {
      secret = openSecret(state.secretCiphertext, ctx.masterKey);
    } catch {
      log("error", "admin.mfa.secret_unreadable", { adminId }); // ENCRYPTION_KEY changed or the row is damaged: fail closed, recovery codes still work
      return { ok: false, reason: "unavailable" };
    }
    const step = verifyTotp(secret, input.code, ctx.now);
    if (step === null || !(await lc.acceptTotpStep(ctx.db, adminId, step))) return { ok: false, reason: "invalid" };
    return { ok: true, method: "totp" };
  }
  const normalised = normaliseRecoveryCode(input.recoveryCode);
  if (!normalised) return { ok: false, reason: "invalid" };
  if (!(await lc.consumeRecoveryCode(ctx.db, adminId, hashRecoveryCode(normalised), ctx.now))) return { ok: false, reason: "invalid" };
  return { ok: true, method: "recovery", codesRemaining: await lc.countUnusedRecoveryCodes(ctx.db, adminId) };
}

async function limited(ctx: AccountCtx, name: LimiterName, identity: string): Promise<number | null> {
  const d = await consume(ctx.db, name, identity, ctx.now, ctx.env);
  return d.allowed ? null : d.retryAfterSec;
}

// ---------- sign-in: answering the challenge ----------

export type MfaLoginOutcome =
  | { ok: true; admin: NonNullable<Awaited<ReturnType<typeof findAdminById>>>; session: IssuedSession; method: "totp" | "recovery"; codesRemaining?: number }
  | { ok: false; code: "invalid_challenge" | "invalid_code" | "unavailable" }
  | { ok: false; code: "rate_limited"; retryAfterSec: number };

/** Completes a sign-in that passed the password step. Counts the attempt first, so every guess is limited. */
export async function completeMfaLogin(ctx: AccountCtx, input: { challenge: unknown } & SecondFactor & { previousToken?: string | null; userAgent?: string | null; correlationId?: string | null }): Promise<MfaLoginOutcome> {
  if (!looksLikeToken(input.challenge)) return { ok: false, code: "invalid_challenge" };
  const tokenHash = hashToken(input.challenge);
  const adminId = await lc.claimChallengeAttempt(ctx.db, tokenHash, ctx.now);
  if (!adminId) return { ok: false, code: "invalid_challenge" };
  const wait = await limited(ctx, "adminMfa", `admin:${adminId}`);
  if (wait !== null) return { ok: false, code: "rate_limited", retryAfterSec: wait };
  const admin = await findAdminById(ctx.db, adminId);
  if (!admin || admin.status !== "active" || !admin.mfaEnabledAt) return { ok: false, code: "invalid_challenge" };
  const factor = await verifySecondFactor(ctx, adminId, input);
  if (!factor.ok) {
    const reason = factor.reason === "unavailable" ? "second_factor_unavailable" : "second_factor_invalid";
    log("warn", "admin.login.failed", { adminId, reason });
    await lc.recordFailedAdminLogin(ctx.db, actorOf(admin, input.correlationId ?? null), reason, input.userAgent); // never changes the answer
    return { ok: false, code: factor.reason === "unavailable" ? "unavailable" : "invalid_code" };
  }
  if (!(await lc.finishChallenge(ctx.db, tokenHash, ctx.now))) return { ok: false, code: "invalid_challenge" }; // closed by a concurrent request
  if (factor.method === "recovery") await lc.auditRecoveryUsed(ctx.db, actorOf(admin, input.correlationId ?? null), factor.codesRemaining ?? 0);
  if (input.previousToken) await endSession(ctx.db, input.previousToken, ctx.now);
  const session = await lc.signInWithAudit(ctx.db, actorOf(admin, input.correlationId ?? null), factor.method, input.userAgent, (tx) => issueSession(tx, "admin", admin.id, ctx.now, input.userAgent));
  return { ok: true, admin, session, method: factor.method, codesRemaining: factor.codesRemaining };
}

// ---------- enrolment ----------

export type EnrolStart = { ok: true; secret: string; otpauthUri: string; qr: string } | { ok: false; code: "already_enabled" | "unavailable" | "not_found" };

/** Creates (or replaces) a pending secret. It protects nothing until the owner proves a code from it. */
export async function startMfaEnrolment(ctx: AccountCtx, adminId: string): Promise<EnrolStart> {
  if (!ctx.masterKey) return { ok: false, code: "unavailable" };
  const admin = await findAdminById(ctx.db, adminId);
  if (!admin) return { ok: false, code: "not_found" };
  const secret = newTotpSecret();
  if (!(await lc.beginMfaEnrolment(ctx.db, adminId, sealSecret(secret, ctx.masterKey)))) return { ok: false, code: "already_enabled" };
  const uri = otpauthUri(secret, admin.email);
  return { ok: true, secret, otpauthUri: uri, qr: await qrDataUri(uri) };
}

export type EnrolFinish = { ok: true; recoveryCodes: string[] } | { ok: false; code: "invalid_code" | "not_started" | "unavailable" | "not_found" };

/** Verifies the first code from the authenticator, switches two-step verification on and returns the recovery codes ONCE. */
export async function confirmMfaEnrolment(ctx: AccountCtx, adminId: string, input: { code: unknown; keepSessionId?: string; correlationId?: string | null }): Promise<EnrolFinish> {
  if (!ctx.masterKey) return { ok: false, code: "unavailable" };
  const admin = await findAdminById(ctx.db, adminId);
  if (!admin) return { ok: false, code: "not_found" };
  const state = await lc.getMfaState(ctx.db, adminId);
  if (!state?.secretCiphertext || state.enabledAt) return { ok: false, code: "not_started" };
  let secret: string;
  try {
    secret = openSecret(state.secretCiphertext, ctx.masterKey);
  } catch {
    return { ok: false, code: "unavailable" };
  }
  const step = verifyTotp(secret, input.code, ctx.now);
  if (step === null) return { ok: false, code: "invalid_code" };
  const { codes, hashes } = newRecoveryCodes();
  if (!(await lc.enableMfa(ctx.db, actorOf(admin, input.correlationId ?? null), { step, codeHashes: hashes, now: ctx.now, keepSessionId: input.keepSessionId }))) return { ok: false, code: "not_started" };
  return { ok: true, recoveryCodes: codes };
}

// ---------- own two-step management ----------

export type ProtectFailure = { ok: false; code: "wrong_password" | "invalid_code" | "not_enabled" | "required_by_policy" | "unavailable" | "not_found" } | { ok: false; code: "rate_limited"; retryAfterSec: number };
export type ProtectedOutcome<T = object> = ({ ok: true } & T) | ProtectFailure;

/** Password AND a second factor: what disabling two-step verification or regenerating recovery codes demands. */
async function proveOwnership(ctx: AccountCtx, adminId: string, input: { password: unknown } & SecondFactor): Promise<ProtectFailure | null> {
  const wait = await limited(ctx, "adminMfa", `admin:${adminId}`);
  if (wait !== null) return { ok: false, code: "rate_limited", retryAfterSec: wait };
  const admin = await findAdminById(ctx.db, adminId);
  if (!admin || admin.status !== "active") return { ok: false, code: "not_found" };
  if (!admin.mfaEnabledAt) return { ok: false, code: "not_enabled" };
  if (!(await checkPassword(input.password, admin.passwordHash)).ok) return { ok: false, code: "wrong_password" };
  const factor = await verifySecondFactor(ctx, adminId, input);
  if (!factor.ok) return { ok: false, code: factor.reason === "unavailable" ? "unavailable" : "invalid_code" };
  return null;
}

/** Switches two-step verification off for the signed-in administrator. Refused while the deployment requires it. */
export async function disableOwnMfa(ctx: AccountCtx, adminId: string, input: { password: unknown } & SecondFactor & { keepSessionId?: string; correlationId?: string | null }): Promise<ProtectedOutcome> {
  if (ctx.mfaRequired) return { ok: false, code: "required_by_policy" };
  const refused = await proveOwnership(ctx, adminId, input);
  if (refused) return refused;
  const admin = (await findAdminById(ctx.db, adminId))!;
  await lc.disableMfa(ctx.db, actorOf(admin, input.correlationId ?? null), adminId, ctx.now, { keepSessionId: input.keepSessionId, action: "admin.mfa.disable" });
  return { ok: true };
}

/** Replaces the recovery codes (the old ones stop working) and returns the new ones ONCE. */
export async function regenerateRecoveryCodes(ctx: AccountCtx, adminId: string, input: { password: unknown } & SecondFactor & { correlationId?: string | null }): Promise<ProtectedOutcome<{ recoveryCodes: string[] }>> {
  const refused = await proveOwnership(ctx, adminId, input);
  if (refused) return refused;
  const admin = (await findAdminById(ctx.db, adminId))!;
  const { codes, hashes } = newRecoveryCodes();
  await lc.replaceRecoveryCodes(ctx.db, actorOf(admin, input.correlationId ?? null), hashes, ctx.now);
  return { ok: true, recoveryCodes: codes };
}

// ---------- own sessions ----------

export const listMySessions = (ctx: Pick<AccountCtx, "db" | "now">, adminId: string) => lc.listOwnSessions(ctx.db, adminId, ctx.now, SESSION_POLICY.admin.idleMs);

export async function mySecurity(ctx: Pick<AccountCtx, "db" | "mfaRequired" | "masterKey">, adminId: string): Promise<{ mfaEnabled: boolean; mfaPending: boolean; mfaRequired: boolean; mfaAvailable: boolean; codesRemaining: number }> {
  const state = await lc.getMfaState(ctx.db, adminId);
  return {
    mfaEnabled: Boolean(state?.enabledAt),
    mfaPending: Boolean(state?.secretCiphertext && !state.enabledAt),
    mfaRequired: ctx.mfaRequired,
    mfaAvailable: ctx.masterKey !== null,
    codesRemaining: state?.enabledAt ? await lc.countUnusedRecoveryCodes(ctx.db, adminId) : 0,
  };
}

// ---------- invitations ----------

export type InviteOutcome =
  | { ok: true; id: string; expiresAt: Date; delivery: "email" | "manual"; inviteUrl?: string }
  | { ok: false; errors: string[] };

/**
 * Creates an invitation with the role the inviter chose. The link goes out by email when a provider is configured. Otherwise (or if
 * sending fails) it is returned ONCE to the inviter for hand-over through a channel they trust; it is stored only as a hash and can
 * be withdrawn at any time. Nothing is ever presented as "emailed" when it was not.
 */
export async function inviteAdministrator(ctx: AccountCtx, actor: AuditActor, input: { email: unknown; name: unknown; role: unknown }): Promise<InviteOutcome> {
  const email = normalizeEmail(input.email);
  const name = validateName(input.name);
  const errors: string[] = [];
  if (!email.ok) errors.push(...email.errors);
  if (!name.ok) errors.push(...name.errors);
  if (input.role !== "admin" && input.role !== "super_admin") errors.push("role must be admin or super_admin");
  if (errors.length || !email.ok || !name.ok || (input.role !== "admin" && input.role !== "super_admin")) return { ok: false, errors };
  const role: AdminRole = input.role;
  const { token, hash } = newSessionToken();
  const expiresAt = new Date(ctx.now.getTime() + ADMIN_INVITATION_TTL_MS);
  const created = await lc.createInvitation(ctx.db, actor, { email: email.value, name: name.value, role, tokenHash: hash, expiresAt, now: ctx.now });
  let delivered = ctx.email.delivers !== false;
  if (delivered) {
    try {
      await ctx.email.sendAdminInvitationEmail({ to: email.value, name: name.value, token, expiresAt, invitedBy: actor.adminEmail, role });
    } catch (e) {
      delivered = false;
      log("error", "auth.email_failed", { type: "admin_invitation", ...errorFields(e) });
    }
  }
  if (delivered) return { ok: true, id: created.id, expiresAt, delivery: "email" };
  return { ok: true, id: created.id, expiresAt, delivery: "manual", inviteUrl: `${ctx.siteUrl ?? ""}/admin/accept-invite#token=${token}` };
}

export type AcceptOutcome = { ok: true; email: string } | { ok: false; code: "invalid_token" | "email_taken" } | { ok: false; code: "weak_password"; errors: string[] };

/** The invitee sets their own password. They are NOT signed in: they sign in normally afterwards (and enrol in two-step if required). */
export async function acceptAdminInvitation(ctx: AccountCtx, input: { token: unknown; password: unknown; correlationId?: string | null }): Promise<AcceptOutcome> {
  if (!looksLikeToken(input.token)) return { ok: false, code: "invalid_token" };
  const tokenHash = hashToken(input.token);
  const inv = await lc.getLiveInvitation(ctx.db, tokenHash, ctx.now);
  if (!inv) return { ok: false, code: "invalid_token" };
  const policy = validatePassword(input.password, { email: inv.email, name: inv.name }); // before spending the token
  if (!policy.ok) return { ok: false, code: "weak_password", errors: policy.errors };
  const out = await lc.acceptInvitation(ctx.db, { tokenHash, passwordHash: await hashNewPassword(policy.value), now: ctx.now, correlationId: input.correlationId });
  return out.ok ? { ok: true, email: out.admin.email } : { ok: false, code: out.code };
}
