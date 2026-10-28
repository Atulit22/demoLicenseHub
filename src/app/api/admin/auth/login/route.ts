import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/admin/auth/login { email, password }: administrator sign-in (separate cookie, short session).
export const POST = buildAuthHandlers().adminLogin;
