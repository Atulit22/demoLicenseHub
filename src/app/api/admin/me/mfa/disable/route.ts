import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/me/mfa/disable { password, code | recoveryCode }
export const POST = buildAdminAccountHandlers().mfaDisable;
