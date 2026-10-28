// Session cookies. The cookie value is the raw random session token and nothing else; the database only ever
// holds its hash. Two cookies, one per identity class, so signing in as an administrator never replaces a
// customer's session (and vice versa).
//
//   HttpOnly   JavaScript cannot read it, so an XSS bug cannot lift the session
//   Secure     over HTTPS only (whenever the site URL is https, and always in production)
//   SameSite   Lax for customers (following a link to the site keeps you signed in); Strict for administrators
//   Path=/     required by the __Host- prefix, which also forbids a Domain attribute, so a sibling
//              sub-domain cannot set or shadow it. The prefix is used whenever Secure is.
//   Max-Age    the session's absolute lifetime (the server enforces expiry regardless of the cookie)

import type { Audience } from "./types";

const NAMES = {
  customer: { secure: "__Host-lh_session", plain: "lh_session" },
  admin: { secure: "__Host-lh_admin", plain: "lh_admin" },
} as const;

export const cookieName = (kind: Audience, secure: boolean): string => NAMES[kind][secure ? "secure" : "plain"];

export function parseCookies(header: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    if (name && !out.has(name)) out.set(name, part.slice(i + 1).trim()); // the first occurrence wins; a duplicate cannot override it
  }
  return out;
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

/** The session token the browser sent for this identity class, or null if absent or malformed. */
export function readSessionToken(request: Request, kind: Audience, secure: boolean): string | null {
  const v = parseCookies(request.headers.get("cookie")).get(cookieName(kind, secure));
  return v && TOKEN_SHAPE.test(v) ? v : null;
}

const attrs = (kind: Audience, secure: boolean) => ["Path=/", "HttpOnly", `SameSite=${kind === "admin" ? "Strict" : "Lax"}`, ...(secure ? ["Secure"] : [])];

export function sessionCookie(kind: Audience, token: string, maxAgeSeconds: number, secure: boolean): string {
  return [`${cookieName(kind, secure)}=${token}`, `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`, ...attrs(kind, secure)].join("; ");
}

export function clearedCookie(kind: Audience, secure: boolean): string {
  return [`${cookieName(kind, secure)}=`, "Max-Age=0", "Expires=Thu, 01 Jan 1970 00:00:00 GMT", ...attrs(kind, secure)].join("; ");
}
