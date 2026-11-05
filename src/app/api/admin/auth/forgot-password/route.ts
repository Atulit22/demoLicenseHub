import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/auth/forgot-password { email }: always 202.
export const POST = buildAdminAccountHandlers().adminForgotPassword;
