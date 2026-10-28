import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/reset-password { token, password }
export const POST = buildAuthHandlers().resetPassword;
