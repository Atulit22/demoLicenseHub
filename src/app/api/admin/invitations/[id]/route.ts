import { buildAdminApi } from "@/server/admin/api";

// DELETE /api/admin/invitations/<id> (admins:manage): withdraws a pending invitation.
export const DELETE = buildAdminApi().adminInviteDelete;
