import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/me/password { currentPassword, newPassword }: administrators only.
export const POST = buildAdminAccountHandlers().passwordChange;
