// Role-based access control. The map below is the single definition of what each administrator role may do;
// roles are stored in the database (AdminUser.role), permissions are not, so changing what a role means is a
// reviewed code change, never a data edit. Customers are a different identity class and hold no permissions.
//
//   admin        day-to-day back office: catalogue content, orders, customers, licence handling, payment visibility.
//                Read-only on pricing and suppliers, because those move money. Cannot delete or approve catalogue
//                records, map supplier products, read configuration or the audit log, or see other administrators.
//   super_admin  everything admin can do, plus pricing and supplier writes, supplier mapping, catalogue approval and
//                deletion, configuration, the audit log and managing administrators.
//
// Naming: "<area>:<action>". docs/ADMIN.md lists every permission and who holds it.

import { PERMISSIONS, type AdminRole, type Permission, type Session } from "./types";

const ADMIN: readonly Permission[] = [
  "dashboard:read",
  "catalogue:read",
  "catalogue:write",
  "pricing:read",
  "supplier:read",
  "orders:read",
  "orders:manage",
  "orders:cancel",
  "payments:read",
  "customers:read",
  "customers:manage",
  "licences:read",
  "licences:manage",
  "coupons:read",
  "support:read",
  "support:manage",
  "reports:read",
];

export const ROLE_PERMISSIONS: Readonly<Record<AdminRole, readonly Permission[]>> = {
  admin: ADMIN,
  super_admin: PERMISSIONS,
};

export const isAdminRole = (v: unknown): v is AdminRole => v === "admin" || v === "super_admin";

export const permissionsOf = (role: AdminRole | undefined): readonly Permission[] => (role && isAdminRole(role) ? ROLE_PERMISSIONS[role] : []);

/** Fails closed: anything that is not an administrator session with a known role holds no permission. */
export function sessionHasPermission(session: Session | null, permission: Permission): boolean {
  return session?.kind === "admin" && permissionsOf(session.role).includes(permission);
}
