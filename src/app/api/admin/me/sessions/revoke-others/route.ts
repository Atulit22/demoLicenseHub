import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/me/sessions/revoke-others
export const POST = buildAdminAccountHandlers().sessionsRevokeOthers;
