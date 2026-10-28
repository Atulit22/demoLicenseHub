// The customer account lifecycle: register, sign in, sign out, verify email, forgot/reset password, change
// password. Each function is a use case over repositories; the HTTP layer (services/authHandlers.ts) only
// validates the request and maps outcomes to responses.
//
// Security properties, each covered by a test in services/auth.integration.ts:
//   - tokens (verification, reset, session) are random, single-purpose, stored only as SHA-256, and compared by
//     hash; verification/reset tokens expire (24 h / 1 h) and are spent by one atomic UPDATE
//   - sign-in failures are identical whether the email is unknown, the password wrong or the account suspended
//   - forgot-password and resend-verification say nothing about whether an account exists
//   - every sign-in, password change and password reset issues a NEW session and revokes the old ones
//   - passwords are validated before a token is spent, so a typo does not burn the reset link

import { hashToken, newSessionToken } from "../commerce/security";
import type { PrismaClient } from "../db/prisma";
import { errorFields, log } from "../logger";
import { changePasswordAndRevokeSessions, consumeVerificationToken, findCustomerAuthByEmail, findCustomerAuthById, registerCustomer, resetPasswordWithToken, resetTokenIsLive, revokeSessionsOf, storeResetToken, storeVerificationToken, upgradePasswordHash, type CustomerAuthRecord } from "../repositories/auth";
import { CustomerError } from "../repositories/customers";
import type { EmailSender } from "./email";
import { checkPassword, hashNewPassword } from "./password";
import { validatePassword } from "./policy";
import { endSession, issueSession, type IssuedSession } from "./session";

export const VERIFICATION_TTL_MS = 24 * 3600_000;
export const RESET_TTL_MS = 3600_000;

export interface AuthCtx {
  db: PrismaClient;
  now: Date;
  email: EmailSender;
}

/** What the API may say about a customer. No hash, no internal flags. */
export interface CustomerProfile {
  email: string;
  name: string | null;
  phone: string | null;
  countryCode: string | null;
  emailVerified: boolean;
  createdAt: Date;
}
export const toProfile = (c: CustomerAuthRecord): CustomerProfile => ({ email: c.email, name: c.name, phone: c.phone, countryCode: c.countryCode, emailVerified: c.emailVerifiedAt !== null, createdAt: c.createdAt });

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
export const looksLikeToken = (v: unknown): v is string => typeof v === "string" && TOKEN_SHAPE.test(v);

async function sendVerification(ctx: AuthCtx, customer: Pick<CustomerAuthRecord, "id" | "email" | "name">): Promise<void> {
  const { token, hash } = newSessionToken();
  const expiresAt = new Date(ctx.now.getTime() + VERIFICATION_TTL_MS);
  await storeVerificationToken(ctx.db, { customerId: customer.id, tokenHash: hash, expiresAt, now: ctx.now });
  try {
    await ctx.email.sendVerificationEmail({ to: customer.email, name: customer.name, token, expiresAt });
  } catch (e) {
    log("error", "auth.email_failed", { type: "verification", ...errorFields(e) }); // a mail failure never fails the request or leaks the token
  }
}

// ---------- register / sign in / sign out ----------

export type Registered = { ok: true; customer: CustomerAuthRecord; session: IssuedSession } | { ok: false; code: "email_taken" };

export async function registerAccount(ctx: AuthCtx, input: { email: string; name: string; password: string }): Promise<Registered> {
  const passwordHash = await hashNewPassword(input.password);
  let customer: CustomerAuthRecord;
  try {
    customer = await registerCustomer(ctx.db, { email: input.email, name: input.name, passwordHash, now: ctx.now });
  } catch (e) {
    if (e instanceof CustomerError && e.code === "email_taken") return { ok: false, code: "email_taken" };
    throw e;
  }
  const session = await issueSession(ctx.db, "customer", customer.id, ctx.now);
  await sendVerification(ctx, customer);
  return { ok: true, customer, session };
}

export type SignedIn = { ok: true; customer: CustomerAuthRecord; session: IssuedSession } | { ok: false };

/** `previousToken` is the session cookie the browser presented, if any: it is revoked, never reused. */
export async function signIn(ctx: AuthCtx, input: { email: string; password: unknown; previousToken?: string | null }): Promise<SignedIn> {
  const customer = await findCustomerAuthByEmail(ctx.db, input.email);
  const check = await checkPassword(input.password, customer?.passwordHash);
  if (!customer || !check.ok || customer.status !== "active") return { ok: false };
  if (check.needsRehash && typeof input.password === "string") await upgradePasswordHash(ctx.db, customer.id, await hashNewPassword(input.password));
  if (input.previousToken) await endSession(ctx.db, input.previousToken, ctx.now);
  return { ok: true, customer, session: await issueSession(ctx.db, "customer", customer.id, ctx.now) };
}

export const signOut = (ctx: AuthCtx, token: string | null): Promise<void> => (token ? endSession(ctx.db, token, ctx.now) : Promise.resolve());

// ---------- email verification ----------

/** True if the token was valid and is now spent. Unknown, expired and already-used tokens are indistinguishable. */
export async function verifyEmail(ctx: AuthCtx, token: unknown): Promise<boolean> {
  if (!looksLikeToken(token)) return false;
  return consumeVerificationToken(ctx.db, hashToken(token), ctx.now);
}

/** Sends a new verification link to a signed-in, still-unverified customer. Silent otherwise. */
export async function resendVerification(ctx: AuthCtx, customerId: string): Promise<void> {
  const customer = await findCustomerAuthById(ctx.db, customerId);
  if (customer && customer.status === "active" && !customer.emailVerifiedAt) await sendVerification(ctx, customer);
}

// ---------- password reset ----------

/** Always resolves the same way. An account gets an email only if it exists and is active. */
export async function requestPasswordReset(ctx: AuthCtx, email: string): Promise<void> {
  const customer = await findCustomerAuthByEmail(ctx.db, email);
  if (!customer || customer.status !== "active") return;
  const { token, hash } = newSessionToken();
  const expiresAt = new Date(ctx.now.getTime() + RESET_TTL_MS);
  await storeResetToken(ctx.db, { customerId: customer.id, tokenHash: hash, expiresAt, now: ctx.now });
  try {
    await ctx.email.sendPasswordResetEmail({ to: customer.email, name: customer.name, token, expiresAt });
  } catch (e) {
    log("error", "auth.email_failed", { type: "password_reset", ...errorFields(e) });
  }
}

export type ResetOutcome = { ok: true } | { ok: false; code: "invalid_token" } | { ok: false; code: "weak_password"; errors: string[] };

export async function resetPassword(ctx: AuthCtx, input: { token: unknown; password: unknown }): Promise<ResetOutcome> {
  if (!looksLikeToken(input.token)) return { ok: false, code: "invalid_token" };
  const tokenHash = hashToken(input.token);
  if (!(await resetTokenIsLive(ctx.db, tokenHash, ctx.now))) return { ok: false, code: "invalid_token" };
  const policy = validatePassword(input.password); // before spending the token: a too-short password must not burn the link
  if (!policy.ok) return { ok: false, code: "weak_password", errors: policy.errors };
  const passwordHash = await hashNewPassword(policy.value);
  return (await resetPasswordWithToken(ctx.db, { tokenHash, passwordHash, now: ctx.now })) ? { ok: true } : { ok: false, code: "invalid_token" };
}

// ---------- change password (signed in) ----------

export type ChangeOutcome = { ok: true; session: IssuedSession } | { ok: false; code: "wrong_password" } | { ok: false; code: "weak_password"; errors: string[] } | { ok: false; code: "not_found" };

/** Verifies the current password, sets the new one, ends ALL sessions, and starts a fresh one for this browser. */
export async function changePassword(ctx: AuthCtx, customerId: string, input: { currentPassword: unknown; newPassword: unknown }): Promise<ChangeOutcome> {
  const customer = await findCustomerAuthById(ctx.db, customerId);
  if (!customer) return { ok: false, code: "not_found" };
  const current = await checkPassword(input.currentPassword, customer.passwordHash);
  if (!current.ok) return { ok: false, code: "wrong_password" };
  const policy = validatePassword(input.newPassword, { email: customer.email, name: customer.name });
  if (!policy.ok) return { ok: false, code: "weak_password", errors: policy.errors };
  if (policy.value === input.currentPassword) return { ok: false, code: "weak_password", errors: ["new password must be different from the current one"] };
  await changePasswordAndRevokeSessions(ctx.db, customerId, await hashNewPassword(policy.value), ctx.now);
  return { ok: true, session: await issueSession(ctx.db, "customer", customerId, ctx.now) };
}

/** Ends every session of one customer (an administrator suspending an account, a "sign out everywhere"). */
export const signOutEverywhere = (ctx: AuthCtx, customerId: string): Promise<number> => revokeSessionsOf(ctx.db, { customerId }, ctx.now);
