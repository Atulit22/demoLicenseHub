import { buildAdminApi } from "@/server/admin/api";

// PATCH /api/admin/admin-users/<id> (admins:manage): role or status of ANOTHER administrator
const api = buildAdminApi();
export const PATCH = api.adminUserPatch;
