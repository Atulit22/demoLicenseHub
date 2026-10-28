import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/verify-email { token }
export const POST = buildAuthHandlers().verifyEmail;
