import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/dashboard (dashboard:read)
const api = buildAdminApi();
export const GET = api.dashboard;
