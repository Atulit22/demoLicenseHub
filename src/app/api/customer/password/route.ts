import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/customer/password { currentPassword, newPassword }
export const POST = buildAuthHandlers().passwordChange;
