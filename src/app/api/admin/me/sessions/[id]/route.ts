import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// DELETE /api/admin/me/sessions/<id>: ends one of your own other sessions.
export const DELETE = buildAdminAccountHandlers().sessionRevoke;
