// Administrator lifecycle persistence: password change and reset, two-step verification, login challenges, invitations and
// the administrator's own sessions. All Prisma access for those use cases lives here.
//
// Rules that hold throughout:
//   - only hashes of tokens and recovery codes are stored or compared; callers hand in the hash, never the token
//   - a one-time value is spent by ONE conditional UPDATE (`usedAt IS NULL AND expiresAt > now`), so two concurrent requests
//     with the same value cannot both succeed
//   - every security-sensitive change writes its audit record in the SAME transaction, so a change and its record commit or
//     roll back together; metadata never contains a secret, a token, a code or a password
//   - a change of credentials ends sessions in the same transaction (the caller then issues a fresh one where appropriate)

import { Prisma, inTransaction, isUniqueViolation, type Db, type PrismaClient } from "../db/prisma";
import { permissionsOf } from "../auth/permissions";
import { AdminRuleError } from "../admin/rules";
import { paged, skipTake, type PageRequest, type Paged } from "../admin/paging";
import { appendAudit, type AuditActor } from "./adminAudit";
import { insertAdmin, AdminError, type AdminAuthRecord } from "./auth";

type Role = "admin" | "super_admin";

// ---------- password change and reset ----------

/**
 * Sets a new password for an administrator who proved the old one, ends EVERY session they have and spends any open reset token,
 * in one transaction with its audit record. The caller issues a fresh session for the browser that made the change.
 */
export function changeAdminPassword(client: PrismaClient, actor: AuditActor, passwordHash: string, now: Date): Promise<{ sessionsEnded: number }> {
  return inTransaction(client, async (tx) => {
    await tx.adminUser.update({ where: { id: actor.adminId }, data: { passwordHash, passwordChangedAt: now }, select: { id: true } });
    const sessionsEnded = (await tx.authSession.updateMany({ where: { adminId: actor.adminId, revokedAt: null }, data: { revokedAt: now } })).count;
    await tx.adminPasswordResetToken.updateMany({ where: { adminId: actor.adminId, usedAt: null }, data: { usedAt: now } });
    await appendAudit(tx, actor, { action: "admin.password.change", entityType: "AdminUser", entityId: actor.adminId, metadata: { sessionsEnded } });
    return { sessionsEnded };
  });
}

/** Stores the hash of a new reset token; any earlier unused token for the administrator stops working. */
export async function storeAdminResetToken(client: PrismaClient, input: { adminId: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void> {
  await inTransaction(client, async (tx) => {
    await tx.adminPasswordResetToken.updateMany({ where: { adminId: input.adminId, usedAt: null }, data: { usedAt: input.now } });
    await tx.adminPasswordResetToken.create({ data: { adminId: input.adminId, tokenHash: input.tokenHash, expiresAt: input.expiresAt, createdAt: input.now }, select: { id: true } });
  });
}

/** Whether a reset token is usable right now for an account that can still sign in. Read-only. */
export async function adminResetTokenIsLive(db: Db, tokenHash: string, now: Date): Promise<boolean> {
  return (await db.adminPasswordResetToken.count({ where: { tokenHash, usedAt: null, expiresAt: { gt: now }, admin: { status: "active" } } })) === 1;
}

/**
 * Spends a reset token, sets the new password, ends every session, spends the administrator's other tokens and any pending
 * login challenge, and audits it, all in one transaction. Two-step verification is NOT touched: a reset never switches it off.
 * Returns false when the token is not usable.
 */
export function resetAdminPasswordWithToken(client: PrismaClient, input: { tokenHash: string; passwordHash: string; now: Date }): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const claimed = await tx.adminPasswordResetToken.updateMany({ where: { tokenHash: input.tokenHash, usedAt: null, expiresAt: { gt: input.now }, admin: { status: "active" } }, data: { usedAt: input.now } });
    if (claimed.count !== 1) return false;
    const { admin } = await tx.adminPasswordResetToken.findUniqueOrThrow({ where: { tokenHash: input.tokenHash }, select: { admin: { select: { id: true, email: true } } } });
    await tx.adminUser.update({ where: { id: admin.id }, data: { passwordHash: input.passwordHash, passwordChangedAt: input.now }, select: { id: true } });
    await tx.adminPasswordResetToken.updateMany({ where: { adminId: admin.id, usedAt: null }, data: { usedAt: input.now } });
    await tx.adminLoginChallenge.updateMany({ where: { adminId: admin.id, usedAt: null }, data: { usedAt: input.now } });
    const sessionsEnded = (await tx.authSession.updateMany({ where: { adminId: admin.id, revokedAt: null }, data: { revokedAt: input.now } })).count;
    await appendAudit(tx, { adminId: admin.id, adminEmail: admin.email, correlationId: null }, { action: "admin.password.reset", entityType: "AdminUser", entityId: admin.id, metadata: { sessionsEnded } });
    return true;
  });
}

// ---------- two-step verification ----------

export interface MfaState {
  enabledAt: Date | null;
  /** Ciphertext of the TOTP secret. Present while enrolment is pending and after it is complete. */
  secretCiphertext: string | null;
  lastStep: number | null;
}

export async function getMfaState(db: Db, adminId: string): Promise<MfaState | null> {
  const a = await db.adminUser.findUnique({ where: { id: adminId }, select: { mfaEnabledAt: true, mfaSecretCiphertext: true, mfaLastStep: true } });
  return a ? { enabledAt: a.mfaEnabledAt, secretCiphertext: a.mfaSecretCiphertext, lastStep: a.mfaLastStep } : null;
}

export const countUnusedRecoveryCodes = (db: Db, adminId: string): Promise<number> => db.adminRecoveryCode.count({ where: { adminId, usedAt: null } });

/** Stores a fresh pending secret. Refused (false) when two-step verification is already on: it must be switched off first. */
export async function beginMfaEnrolment(db: Db, adminId: string, secretCiphertext: string): Promise<boolean> {
  return (await db.adminUser.updateMany({ where: { id: adminId, mfaEnabledAt: null }, data: { mfaSecretCiphertext: secretCiphertext, mfaLastStep: null } })).count === 1;
}

/**
 * Switches two-step verification on after the owner proved a code from the pending secret. Stores the recovery-code hashes
 * (replacing any older set), ends the administrator's OTHER sessions, and audits it. False when there was nothing pending
 * (not started, or already on).
 */
export function enableMfa(client: PrismaClient, actor: AuditActor, input: { step: number; codeHashes: string[]; now: Date; keepSessionId?: string }): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const done = await tx.adminUser.updateMany({ where: { id: actor.adminId, mfaEnabledAt: null, mfaSecretCiphertext: { not: null } }, data: { mfaEnabledAt: input.now, mfaLastStep: input.step } });
    if (done.count !== 1) return false;
    await tx.adminRecoveryCode.deleteMany({ where: { adminId: actor.adminId } });
    await tx.adminRecoveryCode.createMany({ data: input.codeHashes.map((codeHash) => ({ adminId: actor.adminId, codeHash, createdAt: input.now })) });
    const sessionsEnded = (await tx.authSession.updateMany({ where: { adminId: actor.adminId, revokedAt: null, ...(input.keepSessionId ? { id: { not: input.keepSessionId } } : {}) }, data: { revokedAt: input.now } })).count;
    await appendAudit(tx, actor, { action: "admin.mfa.enable", entityType: "AdminUser", entityId: actor.adminId, metadata: { codes: input.codeHashes.length, sessionsEnded } });
    return true;
  });
}

/**
 * Accepts a TOTP time-step once. True only if `step` is newer than the last accepted one, decided by a single conditional UPDATE, so
 * the same code (or an older one) can never be used twice, even by two simultaneous requests.
 */
export async function acceptTotpStep(db: Db, adminId: string, step: number): Promise<boolean> {
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    UPDATE "AdminUser" SET "mfaLastStep" = ${step}
    WHERE id = ${adminId} AND "mfaEnabledAt" IS NOT NULL AND ("mfaLastStep" IS NULL OR "mfaLastStep" < ${step})
    RETURNING id`);
  return rows.length === 1;
}

/** Spends one recovery code (by hash). True exactly once per code. */
export async function consumeRecoveryCode(db: Db, adminId: string, codeHash: string, now: Date): Promise<boolean> {
  return (await db.adminRecoveryCode.updateMany({ where: { adminId, codeHash, usedAt: null }, data: { usedAt: now } })).count === 1;
}

/** Replaces the whole recovery-code set (the old codes stop working) and audits it. */
export function replaceRecoveryCodes(client: PrismaClient, actor: AuditActor, codeHashes: string[], now: Date): Promise<void> {
  return inTransaction(client, async (tx) => {
    await tx.adminRecoveryCode.deleteMany({ where: { adminId: actor.adminId } });
    await tx.adminRecoveryCode.createMany({ data: codeHashes.map((codeHash) => ({ adminId: actor.adminId, codeHash, createdAt: now })) });
    await appendAudit(tx, actor, { action: "admin.mfa.recovery_regenerate", entityType: "AdminUser", entityId: actor.adminId, metadata: { codes: codeHashes.length } });
  });
}

export const auditRecoveryUsed = (db: Db, actor: AuditActor, remaining: number): Promise<void> => appendAudit(db, actor, { action: "admin.mfa.recovery_used", entityType: "AdminUser", entityId: actor.adminId, metadata: { codesRemaining: remaining } });

/**
 * Switches two-step verification off for `targetId`: secret, recovery codes and pending challenges are removed. `byAdminId` is
 * the person doing it (the owner themselves, or a super administrator resetting someone who lost their device). The target's
 * sessions end, except `keepSessionId` (the owner's own, current one).
 */
export function disableMfa(client: PrismaClient, actor: AuditActor, targetId: string, now: Date, o: { keepSessionId?: string; action: "admin.mfa.disable" | "admin.mfa.reset" }): Promise<{ sessionsEnded: number; wasEnabled: boolean }> {
  return inTransaction(client, async (tx) => {
    const cur = await tx.adminUser.findUnique({ where: { id: targetId }, select: { mfaEnabledAt: true, mfaSecretCiphertext: true } });
    if (!cur) throw new AdminRuleError("not_found", "The administrator was not found.");
    const wasEnabled = cur.mfaEnabledAt !== null;
    await tx.adminUser.update({ where: { id: targetId }, data: { mfaSecretCiphertext: null, mfaEnabledAt: null, mfaLastStep: null }, select: { id: true } });
    await tx.adminRecoveryCode.deleteMany({ where: { adminId: targetId } });
    await tx.adminLoginChallenge.updateMany({ where: { adminId: targetId, usedAt: null }, data: { usedAt: now } });
    const sessionsEnded = (await tx.authSession.updateMany({ where: { adminId: targetId, revokedAt: null, ...(o.keepSessionId ? { id: { not: o.keepSessionId } } : {}) }, data: { revokedAt: now } })).count;
    await appendAudit(tx, actor, { action: o.action, entityType: "AdminUser", entityId: targetId, metadata: { wasEnabled, sessionsEnded } });
    return { sessionsEnded, wasEnabled };
  });
}

/**
 * A super administrator resets ANOTHER administrator's two-step verification. The actor's authority is re-checked inside the
 * transaction and the lock shared with role changes, so a permission removed a moment ago no longer counts.
 */
export function resetMfaOfAdmin(client: PrismaClient, actor: AuditActor, targetId: string, reason: string, now: Date): Promise<{ sessionsEnded: number; wasEnabled: boolean }> {
  return inTransaction(client, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('AdminUser.role-and-status'))`;
    const actorRow = await tx.adminUser.findUnique({ where: { id: actor.adminId }, select: { role: true, status: true } });
    if (!actorRow || actorRow.status !== "active" || !permissionsOf(actorRow.role).includes("admins:manage")) throw new AdminRuleError("forbidden", "You no longer have permission to manage administrators.");
    if (actor.adminId === targetId) throw new AdminRuleError("self_change", "You cannot reset your own two-step verification here. Use your account page.");
    const target = await tx.adminUser.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!target) throw new AdminRuleError("not_found", "The administrator was not found.");
    const cur = await tx.adminUser.findUniqueOrThrow({ where: { id: targetId }, select: { mfaEnabledAt: true } });
    await tx.adminUser.update({ where: { id: targetId }, data: { mfaSecretCiphertext: null, mfaEnabledAt: null, mfaLastStep: null }, select: { id: true } });
    await tx.adminRecoveryCode.deleteMany({ where: { adminId: targetId } });
    await tx.adminLoginChallenge.updateMany({ where: { adminId: targetId, usedAt: null }, data: { usedAt: now } });
    const sessionsEnded = (await tx.authSession.updateMany({ where: { adminId: targetId, revokedAt: null }, data: { revokedAt: now } })).count;
    await appendAudit(tx, actor, { action: "admin.mfa.reset", entityType: "AdminUser", entityId: targetId, metadata: { wasEnabled: cur.mfaEnabledAt !== null, sessionsEnded, reason } });
    return { sessionsEnded, wasEnabled: cur.mfaEnabledAt !== null };
  });
}

// ---------- login challenge (the step between password and second factor) ----------

export const MAX_CHALLENGE_ATTEMPTS = 5;

/** A new pending sign-in. Any earlier unused challenge for the administrator is closed, so only the latest can be completed. */
export async function createLoginChallenge(client: PrismaClient, input: { adminId: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void> {
  await inTransaction(client, async (tx) => {
    await tx.adminLoginChallenge.updateMany({ where: { adminId: input.adminId, usedAt: null }, data: { usedAt: input.now } });
    await tx.adminLoginChallenge.create({ data: { adminId: input.adminId, tokenHash: input.tokenHash, expiresAt: input.expiresAt, createdAt: input.now }, select: { id: true } });
  });
}

/**
 * Counts ONE attempt against a challenge and returns whose it is, or null when it is unknown, used, expired or out of attempts.
 * Counting happens before the code is looked at, so every guess spends an attempt whether or not it is right.
 */
export async function claimChallengeAttempt(db: Db, tokenHash: string, now: Date): Promise<string | null> {
  const rows = await db.$queryRaw<{ adminId: string }[]>(Prisma.sql`
    UPDATE "AdminLoginChallenge" SET "attempts" = "attempts" + 1
    WHERE "tokenHash" = ${tokenHash} AND "usedAt" IS NULL AND "expiresAt" > ${now} AND "attempts" < ${MAX_CHALLENGE_ATTEMPTS}
    RETURNING "adminId"`);
  return rows[0]?.adminId ?? null;
}

/** Closes a challenge after a successful second factor. True exactly once, so two simultaneous correct answers issue one session. */
export async function finishChallenge(db: Db, tokenHash: string, now: Date): Promise<boolean> {
  return (await db.adminLoginChallenge.updateMany({ where: { tokenHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } })).count === 1;
}

/** Housekeeping for a scheduled job: spent or expired challenges, reset tokens and unusable invitations older than `graceDays`. */
export async function purgeAdminLifecycleRows(db: Db, now: Date, graceDays = 7): Promise<number> {
  const cutoff = new Date(now.getTime() - graceDays * 86_400_000);
  const [a, b, c] = await Promise.all([
    db.adminLoginChallenge.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } }),
    db.adminPasswordResetToken.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } }),
    db.adminInvitation.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } }),
  ]);
  return a.count + b.count + c.count;
}

// ---------- sign-in events (audit) ----------

/**
 * The most one administrator gets of the SAME failure record in a row. The audit table only ever grows, so a flood of guesses must not
 * become a flood of rows; the rate limiters already stop the guessing, and the log line is written for every failure regardless.
 */
export const FAILED_LOGIN_AUDIT_WINDOW_MINUTES = 5;

/**
 * Writes one successful sign-in: the session AND its audit record commit together, so there is never a session without a record (or a
 * record of a sign-in that did not happen). `issue` creates the session with the transaction handle it is given.
 */
export function signInWithAudit<T>(client: PrismaClient, actor: AuditActor, method: "password" | "totp" | "recovery", userAgent: string | null | undefined, issue: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return inTransaction(client, async (tx) => {
    const issued = await issue(tx);
    await appendAudit(tx, actor, { action: "admin.login", entityType: "AdminUser", entityId: actor.adminId, metadata: { method, client: userAgent ?? null } });
    return issued;
  });
}

export type FailedLoginReason = "wrong_password" | "account_disabled" | "second_factor_invalid" | "second_factor_unavailable";

/**
 * Records a refused sign-in for an administrator that EXISTS (password wrong, account disabled, second factor wrong). It never stores
 * what was typed: only the reason and a coarse client label. At most one row per administrator and reason per
 * FAILED_LOGIN_AUDIT_WINDOW_MINUTES (judged by the database clock, in UTC like the stored timestamps). Best effort by design: the caller must
 * answer the request the same way whether or not this succeeds, so it never throws. Returns whether a row was written.
 */
export async function recordFailedAdminLogin(client: PrismaClient, actor: AuditActor, reason: FailedLoginReason, userAgent: string | null | undefined): Promise<boolean> {
  try {
    return await inTransaction(client, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"admin.login.failed:" + actor.adminId}))`;
      const recent = await tx.$queryRaw<{ one: number }[]>`SELECT 1 AS one FROM "AdminAuditLog" WHERE "adminId" = ${actor.adminId} AND "action" = 'admin.login.failed' AND "metadata"->>'reason' = ${reason} AND "createdAt" > (now() AT TIME ZONE 'UTC') - make_interval(mins => ${FAILED_LOGIN_AUDIT_WINDOW_MINUTES}) LIMIT 1`;
      if (recent.length) return false;
      await appendAudit(tx, actor, { action: "admin.login.failed", entityType: "AdminUser", entityId: actor.adminId, metadata: { reason, client: userAgent ?? null } });
      return true;
    });
  } catch {
    return false;
  }
}

/**
 * Signs an administrator out: revokes the session behind this cookie token hash and records it, in one transaction. Only an ADMIN
 * session that was still live is recorded, so a repeated sign-out, an unknown cookie or a customer cookie writes nothing.
 */
export function endAdminSessionWithAudit(client: PrismaClient, tokenHash: string, correlationId: string | null, now: Date): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const live = await tx.authSession.findFirst({ where: { tokenHash, revokedAt: null, adminId: { not: null } }, select: { id: true, adminId: true, admin: { select: { email: true } } } });
    if (!live || !live.adminId || !live.admin) return false;
    const done = await tx.authSession.updateMany({ where: { id: live.id, revokedAt: null }, data: { revokedAt: now } });
    if (done.count !== 1) return false; // a concurrent sign-out got there first
    await appendAudit(tx, { adminId: live.adminId, adminEmail: live.admin.email, correlationId }, { action: "admin.logout", entityType: "AdminUser", entityId: live.adminId, metadata: {} });
    return true;
  });
}

// ---------- own sessions ----------

export interface OwnSession {
  id: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  userAgent: string | null;
}

/**
 * The administrator's live sessions, newest first. Never a token or its hash. `idleMs` hides sessions that have already lapsed
 * by inactivity, so the list shows only sessions that could still be used.
 */
export function listOwnSessions(db: Db, adminId: string, now: Date, idleMs: number): Promise<OwnSession[]> {
  return db.authSession.findMany({
    where: { adminId, revokedAt: null, expiresAt: { gt: now }, lastUsedAt: { gt: new Date(now.getTime() - idleMs) } },
    select: { id: true, createdAt: true, lastUsedAt: true, expiresAt: true, userAgent: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
  });
}

/** Revokes one session, only if it is this administrator's own. False when it is not theirs, does not exist or already ended. */
export function revokeOwnSession(client: PrismaClient, actor: AuditActor, sessionId: string, now: Date): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const done = await tx.authSession.updateMany({ where: { id: sessionId, adminId: actor.adminId, revokedAt: null }, data: { revokedAt: now } });
    if (done.count !== 1) return false;
    await appendAudit(tx, actor, { action: "admin.session.revoke", entityType: "AdminUser", entityId: actor.adminId, metadata: { scope: "one" } });
    return true;
  });
}

/** Revokes every other session of the administrator, sparing `keepSessionId`. Returns how many ended. */
export function revokeOtherOwnSessions(client: PrismaClient, actor: AuditActor, keepSessionId: string, now: Date): Promise<number> {
  return inTransaction(client, async (tx) => {
    const count = (await tx.authSession.updateMany({ where: { adminId: actor.adminId, revokedAt: null, id: { not: keepSessionId } }, data: { revokedAt: now } })).count;
    if (count > 0) await appendAudit(tx, actor, { action: "admin.session.revoke", entityType: "AdminUser", entityId: actor.adminId, metadata: { scope: "others", sessionsEnded: count } });
    return count;
  });
}

// ---------- invitations ----------

export interface InvitationRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  invitedByEmail: string;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  /** pending until accepted, revoked or past its expiry. */
  state: "pending" | "accepted" | "revoked" | "expired";
}

const invitationSelect = { id: true, email: true, name: true, role: true, invitedByEmail: true, createdAt: true, expiresAt: true, acceptedAt: true, revokedAt: true } as const;
const stateOf = (r: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date }, now: Date): InvitationRow["state"] => (r.acceptedAt ? "accepted" : r.revokedAt ? "revoked" : r.expiresAt <= now ? "expired" : "pending");

/** Newest first. The token hash is never selected. */
export async function listInvitations(db: Db, page: PageRequest, now: Date): Promise<Paged<InvitationRow>> {
  const [rows, total] = await Promise.all([
    db.adminInvitation.findMany({ select: invitationSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(page) }),
    db.adminInvitation.count(),
  ]);
  return paged(rows.map((r) => ({ ...r, state: stateOf(r, now) })), total, page);
}

/**
 * Creates an invitation for an address that is not yet an administrator, replacing any earlier pending invitation to the same
 * address (so re-inviting is also "resend": the old link stops working). The actor's authority is re-checked inside the transaction.
 */
export function createInvitation(client: PrismaClient, actor: AuditActor, input: { email: string; name: string; role: Role; tokenHash: string; expiresAt: Date; now: Date }): Promise<{ id: string }> {
  return inTransaction(client, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('AdminUser.role-and-status'))`;
    const actorRow = await tx.adminUser.findUnique({ where: { id: actor.adminId }, select: { role: true, status: true } });
    if (!actorRow || actorRow.status !== "active" || !permissionsOf(actorRow.role).includes("admins:manage")) throw new AdminRuleError("forbidden", "You no longer have permission to manage administrators.");
    if (await tx.adminUser.count({ where: { email: input.email } })) throw new AdminRuleError("conflict", "An administrator with that email address already exists.");
    await tx.adminInvitation.updateMany({ where: { email: input.email, acceptedAt: null, revokedAt: null }, data: { revokedAt: input.now } });
    const created = await tx.adminInvitation.create({
      data: { email: input.email, name: input.name, role: input.role, tokenHash: input.tokenHash, invitedById: actor.adminId, invitedByEmail: actor.adminEmail, expiresAt: input.expiresAt, createdAt: input.now },
      select: { id: true },
    });
    await appendAudit(tx, actor, { action: "admin.invite", entityType: "AdminInvitation", entityId: created.id, metadata: { email: input.email, role: input.role, expiresAt: input.expiresAt } });
    return created;
  });
}

/** Withdraws a pending invitation. The link stops working at once. */
export function revokeInvitation(client: PrismaClient, actor: AuditActor, id: string, now: Date): Promise<{ id: string }> {
  return inTransaction(client, async (tx) => {
    const actorRow = await tx.adminUser.findUnique({ where: { id: actor.adminId }, select: { role: true, status: true } });
    if (!actorRow || actorRow.status !== "active" || !permissionsOf(actorRow.role).includes("admins:manage")) throw new AdminRuleError("forbidden", "You no longer have permission to manage administrators.");
    const row = await tx.adminInvitation.findUnique({ where: { id }, select: { id: true, email: true, role: true } });
    if (!row) throw new AdminRuleError("not_found", "The invitation was not found.");
    const done = await tx.adminInvitation.updateMany({ where: { id, acceptedAt: null, revokedAt: null }, data: { revokedAt: now } });
    if (done.count !== 1) throw new AdminRuleError("conflict", "This invitation was already accepted or withdrawn.");
    await appendAudit(tx, actor, { action: "admin.invite.revoke", entityType: "AdminInvitation", entityId: id, metadata: { email: row.email, role: row.role } });
    return { id };
  });
}

/** The usable invitation behind a token, or null. Read-only: lets the caller check the password (against this email and name) before the token is spent. */
export function getLiveInvitation(db: Db, tokenHash: string, now: Date): Promise<{ email: string; name: string; role: Role } | null> {
  return db.adminInvitation.findFirst({ where: { tokenHash, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } }, select: { email: true, name: true, role: true } });
}

export type AcceptOutcome = { ok: true; admin: AdminAuthRecord } | { ok: false; code: "invalid_token" | "email_taken" };

/**
 * Spends an invitation and creates the administrator with the role the INVITER chose, in one transaction with the audit record
 * (written under the new administrator's identity). If the address became an administrator in the meantime, nothing is kept and
 * the invitation is not spent.
 */
export async function acceptInvitation(client: PrismaClient, input: { tokenHash: string; passwordHash: string; now: Date; correlationId?: string | null }): Promise<AcceptOutcome> {
  try {
    return await inTransaction(client, async (tx): Promise<AcceptOutcome> => {
      const claimed = await tx.adminInvitation.updateMany({ where: { tokenHash: input.tokenHash, acceptedAt: null, revokedAt: null, expiresAt: { gt: input.now } }, data: { acceptedAt: input.now } });
      if (claimed.count !== 1) return { ok: false, code: "invalid_token" };
      const inv = await tx.adminInvitation.findUniqueOrThrow({ where: { tokenHash: input.tokenHash }, select: { id: true, email: true, name: true, role: true, invitedByEmail: true } });
      const admin = await insertAdmin(tx, { email: inv.email, name: inv.name, passwordHash: input.passwordHash, role: inv.role, now: input.now });
      await appendAudit(tx, { adminId: admin.id, adminEmail: admin.email, correlationId: input.correlationId ?? null }, { action: "admin.invite.accept", entityType: "AdminInvitation", entityId: inv.id, metadata: { role: inv.role, invitedBy: inv.invitedByEmail } });
      return { ok: true, admin };
    });
  } catch (e) {
    if (e instanceof AdminError && e.code === "email_taken") return { ok: false, code: "email_taken" };
    if (isUniqueViolation(e, "email")) return { ok: false, code: "email_taken" };
    throw e;
  }
}
