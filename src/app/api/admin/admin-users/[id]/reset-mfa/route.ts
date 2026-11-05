import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/admin-users/<id>/reset-mfa (admins:manage): recovers another administrator who lost their authenticator.
export const POST = buildAdminApi().adminMfaResetPost;
