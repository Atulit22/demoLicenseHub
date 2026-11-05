import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/auth/reset-password { token, password }
export const POST = buildAdminAccountHandlers().adminResetPassword;
