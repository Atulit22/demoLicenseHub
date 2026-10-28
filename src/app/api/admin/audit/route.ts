import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/audit (audit:read)
const api = buildAdminApi();
export const GET = api.audit;
