import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/resend-verification {}: signed-in customers only.
export const POST = buildAuthHandlers().resendVerification;
