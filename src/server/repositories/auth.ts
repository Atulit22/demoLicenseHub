// Authentication persistence: accounts' credentials, sessions and one-time tokens. Only hashes of tokens are
// ever stored or compared here; callers hand in the hash, never the token (see commerce/security.ts).
//
// One-time tokens are consumed with a single conditional UPDATE (`usedAt IS NULL AND expiresAt > now`), so two
// concurrent requests with the same token cannot both succeed: exactly one UPDATE reports a changed row.

import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation } from "../db/prisma";
import { CustomerError } from "./customers";

export type AccountStatus = "active" | "suspended" | "deleted";

/** The customer row as authentication needs it. Never leaves the server layer: the passwordHash is in here. */
export interface CustomerAuthRecord {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  countryCode: string | null;
  status: AccountStatus;
  emailVerifiedAt: Date | null;
  passwordHash: string | null;
  createdAt: Date;
}

const customerAuthSelect = { id: true, email: true, name: true, phone: true, countryCode: true, status: true, emailVerifiedAt: true, passwordHash: true, createdAt: true } as const;

export async function registerCustomer(db: Db, input: { email: string; name: string; passwordHash: string; now: Date }): Promise<CustomerAuthRecord> {
  try {
    return await db.customer.create({ data: { email: input.email, name: input.name, passwordHash: input.passwordHash, passwordChangedAt: input.now }, select: customerAuthSelect });
  } catch (e) {
    if (isUniqueViolation(e, "email")) throw new CustomerError("email_taken");
    throw e;
  }
}

export const findCustomerAuthByEmail = (db: Db, email: string): Promise<CustomerAuthRecord | null> => db.customer.findUnique({ where: { email }, select: customerAuthSelect });
export const findCustomerAuthById = (db: Db, id: string): Promise<CustomerAuthRecord | null> => db.customer.findUnique({ where: { id }, select: customerAuthSelect });

/** Replaces the stored hash (an upgrade to stronger parameters after a successful login). */
export const upgradePasswordHash = (db: Db, customerId: string, passwordHash: string) => db.customer.update({ where: { id: customerId }, data: { passwordHash }, select: { id: true } });

/**
 * Changes a customer's password and ends every session they have, in one transaction. Returns the new
 * session-less state; the caller then issues a fresh session for the browser that made the change.
 */
export async function changePasswordAndRevokeSessions(client: PrismaClient, customerId: string, passwordHash: string, now: Date): Promise<void> {
  await inTransaction(client, async (tx) => {
    await tx.customer.update({ where: { id: customerId }, data: { passwordHash, passwordChangedAt: now }, select: { id: true } });
    await tx.authSession.updateMany({ where: { customerId, revokedAt: null }, data: { revokedAt: now } });
    await tx.passwordResetToken.updateMany({ where: { customerId, usedAt: null }, data: { usedAt: now } });
  });
}

export async function updateOwnProfile(db: Db, customerId: string, patch: { name?: string; phone?: string | null; countryCode?: string | null }) {
  return db.customer.update({ where: { id: customerId }, data: patch, select: customerAuthSelect });
}

// ---------- sessions ----------

export type SessionOwner = { customerId: string } | { adminId: string };

export async function createSession(db: Db, input: { tokenHash: string; owner: SessionOwner; now: Date; expiresAt: Date; userAgent?: string | null }): Promise<{ id: string }> {
  return db.authSession.create({ data: { tokenHash: input.tokenHash, createdAt: input.now, lastUsedAt: input.now, expiresAt: input.expiresAt, userAgent: input.userAgent ?? null, ...input.owner }, select: { id: true } });
}

export interface SessionRow {
  id: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  customer: { id: string; status: AccountStatus } | null;
  admin: { id: string; status: "active" | "disabled"; role: "admin" | "super_admin"; mfaEnabledAt: Date | null } | null;
}

export const findSessionByHash = (db: Db, tokenHash: string): Promise<SessionRow | null> =>
  db.authSession.findUnique({
    where: { tokenHash },
    select: { id: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true, customer: { select: { id: true, status: true } }, admin: { select: { id: true, status: true, role: true, mfaEnabledAt: true } } },
  });

export const touchSession = (db: Db, id: string, now: Date) => db.authSession.updateMany({ where: { id, revokedAt: null }, data: { lastUsedAt: now } });

export async function revokeSessionByHash(db: Db, tokenHash: string, now: Date): Promise<boolean> {
  return (await db.authSession.updateMany({ where: { tokenHash, revokedAt: null }, data: { revokedAt: now } })).count > 0;
}

/** Revokes every live session of one account, optionally sparing one (the browser that just re-authenticated). */
export async function revokeSessionsOf(db: Db, owner: SessionOwner, now: Date, exceptSessionId?: string): Promise<number> {
  return (await db.authSession.updateMany({ where: { ...owner, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) }, data: { revokedAt: now } })).count;
}

/** Housekeeping for a scheduled job: sessions that ended more than `graceDays` ago are deleted. */
export async function purgeEndedSessions(db: Db, now: Date, graceDays = 7): Promise<number> {
  const cutoff = new Date(now.getTime() - graceDays * 86_400_000);
  return (await db.authSession.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } })).count;
}

// ---------- email verification ----------

/** Stores the hash of a new verification token; any earlier unused token for the customer stops working. */
export async function storeVerificationToken(client: PrismaClient, input: { customerId: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void> {
  await inTransaction(client, async (tx) => {
    await tx.emailVerificationToken.updateMany({ where: { customerId: input.customerId, usedAt: null }, data: { usedAt: input.now } });
    await tx.emailVerificationToken.create({ data: { customerId: input.customerId, tokenHash: input.tokenHash, expiresAt: input.expiresAt, createdAt: input.now }, select: { id: true } });
  });
}

/** Consumes the token and marks the address verified, or returns false (unknown, expired, already used). */
export async function consumeVerificationToken(client: PrismaClient, tokenHash: string, now: Date): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const claimed = await tx.emailVerificationToken.updateMany({ where: { tokenHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (claimed.count !== 1) return false;
    const row = await tx.emailVerificationToken.findUniqueOrThrow({ where: { tokenHash }, select: { customerId: true } });
    await tx.customer.updateMany({ where: { id: row.customerId, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
    return true;
  });
}

// ---------- password reset ----------

export async function storeResetToken(client: PrismaClient, input: { customerId: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void> {
  await inTransaction(client, async (tx) => {
    await tx.passwordResetToken.updateMany({ where: { customerId: input.customerId, usedAt: null }, data: { usedAt: input.now } });
    await tx.passwordResetToken.create({ data: { customerId: input.customerId, tokenHash: input.tokenHash, expiresAt: input.expiresAt, createdAt: input.now }, select: { id: true } });
  });
}

/** Whether a reset token is currently usable. Read-only: lets the caller hash the new password only for a live token. */
export async function resetTokenIsLive(db: Db, tokenHash: string, now: Date): Promise<boolean> {
  return (await db.passwordResetToken.count({ where: { tokenHash, usedAt: null, expiresAt: { gt: now } } })) === 1;
}

/**
 * Spends a reset token, sets the new password, marks the address verified (the mailbox was just proven), and
 * revokes every session of the account: all in one transaction. Returns false when the token is not usable.
 */
export async function resetPasswordWithToken(client: PrismaClient, input: { tokenHash: string; passwordHash: string; now: Date }): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const claimed = await tx.passwordResetToken.updateMany({ where: { tokenHash: input.tokenHash, usedAt: null, expiresAt: { gt: input.now } }, data: { usedAt: input.now } });
    if (claimed.count !== 1) return false;
    const { customerId } = await tx.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: input.tokenHash }, select: { customerId: true } });
    await tx.customer.update({ where: { id: customerId }, data: { passwordHash: input.passwordHash, passwordChangedAt: input.now }, select: { id: true } });
    await tx.customer.updateMany({ where: { id: customerId, emailVerifiedAt: null }, data: { emailVerifiedAt: input.now } });
    await tx.passwordResetToken.updateMany({ where: { customerId, usedAt: null }, data: { usedAt: input.now } });
    await tx.authSession.updateMany({ where: { customerId, revokedAt: null }, data: { revokedAt: input.now } });
    return true;
  });
}

// ---------- administrators ----------

export interface AdminAuthRecord {
  id: string;
  email: string;
  name: string;
  role: "admin" | "super_admin";
  status: "active" | "disabled";
  passwordHash: string;
  /** When two-step verification was switched on; null = off. */
  mfaEnabledAt: Date | null;
}
const adminSelect = { id: true, email: true, name: true, role: true, status: true, passwordHash: true, mfaEnabledAt: true } as const;

export class AdminError extends Error {
  readonly code: "email_taken" | "not_found";
  constructor(code: AdminError["code"]) {
    super(code);
    this.name = "AdminError";
    this.code = code;
  }
}

export async function insertAdmin(db: Db, input: { email: string; name: string; passwordHash: string; role: "admin" | "super_admin"; now: Date }): Promise<AdminAuthRecord> {
  try {
    return await db.adminUser.create({ data: { email: input.email, name: input.name, passwordHash: input.passwordHash, role: input.role, passwordChangedAt: input.now }, select: adminSelect });
  } catch (e) {
    if (isUniqueViolation(e, "email")) throw new AdminError("email_taken");
    throw e;
  }
}

export const findAdminByEmail = (db: Db, email: string): Promise<AdminAuthRecord | null> => db.adminUser.findUnique({ where: { email }, select: adminSelect });
export const findAdminById = (db: Db, id: string): Promise<AdminAuthRecord | null> => db.adminUser.findUnique({ where: { id }, select: adminSelect });
export const countAdmins = (db: Db): Promise<number> => db.adminUser.count();

/** A privilege change ends the administrator's existing sessions, so a session cannot outlive the role it was granted under. */
export async function changeAdminRole(client: PrismaClient, adminId: string, role: "admin" | "super_admin", now: Date): Promise<void> {
  await inTransaction(client, async (tx) => {
    const updated = await tx.adminUser.updateMany({ where: { id: adminId }, data: { role } });
    if (updated.count !== 1) throw new AdminError("not_found");
    await tx.authSession.updateMany({ where: { adminId, revokedAt: null }, data: { revokedAt: now } });
  });
}

export async function setAdminStatus(client: PrismaClient, adminId: string, status: "active" | "disabled", now: Date): Promise<void> {
  await inTransaction(client, async (tx) => {
    const updated = await tx.adminUser.updateMany({ where: { id: adminId }, data: { status } });
    if (updated.count !== 1) throw new AdminError("not_found");
    if (status === "disabled") await tx.authSession.updateMany({ where: { adminId, revokedAt: null }, data: { revokedAt: now } });
  });
}
