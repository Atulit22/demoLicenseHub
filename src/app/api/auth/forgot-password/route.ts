import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/forgot-password { email }: the same answer whether or not the account exists.
export const POST = buildAuthHandlers().forgotPassword;
