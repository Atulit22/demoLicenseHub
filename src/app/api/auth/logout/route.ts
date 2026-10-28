import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/logout {}: revokes the server-side session and clears the cookie.
export const POST = buildAuthHandlers().logout;
