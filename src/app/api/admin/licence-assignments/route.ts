import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/licence-assignments (licences:read)
const api = buildAdminApi();
export const GET = api.assignments;
