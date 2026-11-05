import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/me/mfa/recovery-codes { password, code | recoveryCode }
export const POST = buildAdminAccountHandlers().recoveryCodesRegenerate;
