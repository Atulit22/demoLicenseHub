import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/auth/accept-invite { token, password }: the invitee sets their own password.
export const POST = buildAdminAccountHandlers().adminAcceptInvite;
