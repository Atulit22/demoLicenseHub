import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/auth/mfa { challenge, code | recoveryCode }: the second sign-in step (public; the challenge is the credential).
export const POST = buildAdminAccountHandlers().adminMfaLogin;
