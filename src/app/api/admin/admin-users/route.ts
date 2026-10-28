import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/admin-users (admins:read)
const api = buildAdminApi();
export const GET = api.adminUsers;
