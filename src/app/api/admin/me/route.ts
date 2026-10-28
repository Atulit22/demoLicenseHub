import { buildAuthHandlers } from "@/server/services/authHandlers";

// GET /api/admin/me: administrators only (401 anonymous, 403 customer).
export const GET = buildAuthHandlers().adminMe;
