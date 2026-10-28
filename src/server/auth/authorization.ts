// The authorization boundary. Every protected route goes through `authorize`, so "who may do this" is decided
// in one place and never re-implemented per route. It is a pure function of the server-established session.
//
//   no session                         -> 401 authentication_required
//   wrong identity class               -> 403 forbidden   (a customer on an admin route, an admin on a customer route)
//   administrator without permission   -> 403 forbidden
//
// The helpers `requireAuthenticatedCustomer`, `requireAdmin` and `requirePermission` are the same checks for code
// that is not a route (a service or a script) and throw `AuthorizationError` instead of returning a verdict.

import { isAdminRole, sessionHasPermission } from "./permissions";
import type { AdminSession, CustomerSession, Permission, Session } from "./types";

export type AuthLevel = "none" | "customer" | "admin";
export type Verdict = { ok: true } | { ok: false; status: 401 | 403; code: "authentication_required" | "forbidden" };

export function authorize(session: Session | null, spec: { auth: AuthLevel; permission?: Permission }): Verdict {
  if (spec.auth === "none") return { ok: true };
  if (!session) return { ok: false, status: 401, code: "authentication_required" };
  if (spec.auth === "customer" && session.kind !== "customer") return { ok: false, status: 403, code: "forbidden" };
  if (spec.auth === "admin") {
    if (session.kind !== "admin") return { ok: false, status: 403, code: "forbidden" };
    // A route with no declared permission still needs an administrator whose role is known: fail closed.
    const allowed = spec.permission ? sessionHasPermission(session, spec.permission) : isAdminRole(session.role);
    if (!allowed) return { ok: false, status: 403, code: "forbidden" };
  }
  return { ok: true };
}

export class AuthorizationError extends Error {
  readonly status: 401 | 403;
  constructor(status: 401 | 403) {
    super(status === 401 ? "authentication_required" : "forbidden");
    this.name = "AuthorizationError";
    this.status = status;
  }
}

function must(v: Verdict): void {
  if (!v.ok) throw new AuthorizationError(v.status);
}

export function requireAuthenticatedCustomer(session: Session | null): CustomerSession {
  must(authorize(session, { auth: "customer" }));
  return session as CustomerSession;
}
export function requireAdmin(session: Session | null): AdminSession {
  must(authorize(session, { auth: "admin" }));
  return session as AdminSession;
}
export function requirePermission(session: Session | null, permission: Permission): AdminSession {
  must(authorize(session, { auth: "admin", permission }));
  return session as AdminSession;
}
