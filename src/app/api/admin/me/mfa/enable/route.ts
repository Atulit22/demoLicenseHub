import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/me/mfa/enable { code }
export const POST = buildAdminAccountHandlers().mfaEnable;
