import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// GET /api/admin/me/security: two-step state and the administrators own sessions.
export const GET = buildAdminAccountHandlers().securityGet;
