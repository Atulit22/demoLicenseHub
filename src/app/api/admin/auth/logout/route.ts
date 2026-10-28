import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/admin/auth/logout {}
export const POST = buildAuthHandlers().adminLogout;
