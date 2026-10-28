import { buildAuthHandlers } from "@/server/services/authHandlers";

// GET /api/auth/session: the signed-in customer and/or administrator, or nulls. Always 200.
export const GET = buildAuthHandlers().session;
