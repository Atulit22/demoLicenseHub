// Shared authentication types. No imports from the database layer: this file is safe everywhere on the server.

export type AdminRole = "admin" | "super_admin";

export const PERMISSIONS = [
  "dashboard:read",
  "catalogue:read",
  "catalogue:write",
  "catalogue:delete",
  "catalogue:approve",
  "pricing:read",
  "pricing:write",
  "supplier:read",
  "supplier:write",
  "supplier:map",
  "orders:read",
  "orders:manage",
  "orders:cancel",
  "refunds:process",
  "payments:read",
  "customers:read",
  "customers:manage",
  "licences:read",
  "licences:manage",
  "settings:read",
  "settings:manage",
  "admins:read",
  "admins:manage",
  "audit:read",
  "coupons:read",
  "coupons:manage",
  "support:read",
  "support:manage",
  "reports:read",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * Who is making the request, as established by the server from a valid session cookie (or, in tests, by an
 * injected authenticator). Nothing in here is ever taken from the request body or a client-controlled header.
 */
export type Session =
  | { kind: "customer"; id: string; sessionId?: string }
  | { kind: "admin"; id: string; role?: AdminRole; sessionId?: string; /** Two-step verification is on for this account (set from the database, never from the request). */ mfa?: boolean };

export type CustomerSession = Extract<Session, { kind: "customer" }>;
export type AdminSession = Extract<Session, { kind: "admin" }>;

/** Which identity class a route serves. An "admin" route also looks for a customer so it can answer 403, not 401. */
export type Audience = "customer" | "admin";
