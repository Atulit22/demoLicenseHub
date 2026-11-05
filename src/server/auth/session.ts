// Server-side sessions.
//
//   issue    a fresh 256-bit random token; the database stores only its SHA-256 (so a database read cannot be
//            replayed as a login, and the token never appears in page data, logs or responses except in the
//            Set-Cookie header that creates it). Every sign-in issues a NEW token: a session id chosen or
//            known before sign-in is never promoted (session fixation).
//   resolve  token -> hash -> row; refused if revoked, past its absolute expiry, idle for too long, or if the
//            account behind it is no longer active. A refused session is indistinguishable from none.
//   end      revoked in the database. Clearing the cookie alone would leave a copied token valid until expiry.
//
// Lifetimes: customers 30 days absolute / 7 days idle; administrators 8 hours absolute / 30 minutes idle.
// The idle window slides (lastUsedAt is refreshed at most once a minute); the absolute limit never does.

import { hashToken, newSessionToken } from "../commerce/security";
import type { Db } from "../db/prisma";
import { createSession, findSessionByHash, revokeSessionByHash, touchSession } from "../repositories/auth";
import type { Audience, Session } from "./types";

export const SESSION_POLICY = {
  customer: { absoluteMs: 30 * 24 * 3600_000, idleMs: 7 * 24 * 3600_000 },
  admin: { absoluteMs: 8 * 3600_000, idleMs: 30 * 60_000 },
} as const satisfies Record<Audience, { absoluteMs: number; idleMs: number }>;

const TOUCH_EVERY_MS = 60_000;

export interface IssuedSession {
  /** The raw token: goes into the cookie once and nowhere else. */
  token: string;
  expiresAt: Date;
  maxAgeSeconds: number;
}

export async function issueSession(db: Db, kind: Audience, subjectId: string, now: Date, userAgent?: string | null): Promise<IssuedSession> {
  const { token, hash } = newSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_POLICY[kind].absoluteMs);
  await createSession(db, { tokenHash: hash, owner: kind === "customer" ? { customerId: subjectId } : { adminId: subjectId }, now, expiresAt, userAgent });
  return { token, expiresAt, maxAgeSeconds: SESSION_POLICY[kind].absoluteMs / 1000 };
}

export async function resolveSession(db: Db, token: string, kind: Audience, now: Date): Promise<Session | null> {
  const row = await findSessionByHash(db, hashToken(token));
  if (!row || row.revokedAt || row.expiresAt <= now) return null;
  if (now.getTime() - row.lastUsedAt.getTime() > SESSION_POLICY[kind].idleMs) return null;
  let session: Session;
  if (kind === "customer" && row.customer && row.customer.status === "active") session = { kind: "customer", id: row.customer.id, sessionId: row.id };
  else if (kind === "admin" && row.admin && row.admin.status === "active") session = { kind: "admin", id: row.admin.id, role: row.admin.role, sessionId: row.id, mfa: row.admin.mfaEnabledAt !== null };
  else return null; // wrong cookie for this audience, or a suspended / disabled account
  if (now.getTime() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) await touchSession(db, row.id, now);
  return session;
}

/** Revokes the session a token belongs to. Unknown tokens are ignored. */
export async function endSession(db: Db, token: string, now: Date): Promise<void> {
  await revokeSessionByHash(db, hashToken(token), now);
}

/**
 * A short, human label for a session ("Chrome on Windows") from the User-Agent header, so an administrator can tell their own
 * sessions apart. It is a hint for a person, never an identity or a security decision, so it is deliberately coarse; anything
 * unrecognised becomes "Unknown browser". Only letters, digits and spaces ever leave this function.
 */
export function describeUserAgent(ua: string | null | undefined): string {
  const s = (ua ?? "").slice(0, 400);
  const browser = /Edg(?:e|A|iOS)?\//.test(s) ? "Edge" : /OPR\/|Opera/.test(s) ? "Opera" : /Firefox\/|FxiOS/.test(s) ? "Firefox" : /Chrome\/|CriOS/.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : null;
  const os = /Windows/.test(s) ? "Windows" : /Android/.test(s) ? "Android" : /iPhone|iPad|iPod/.test(s) ? "iOS" : /Mac OS X|Macintosh/.test(s) ? "macOS" : /Linux|X11/.test(s) ? "Linux" : null;
  if (!browser && !os) return "Unknown browser";
  return `${browser ?? "Browser"}${os ? ` on ${os}` : ""}`;
}
