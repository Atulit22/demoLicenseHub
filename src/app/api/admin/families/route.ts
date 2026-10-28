import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/families (catalogue:read)
const api = buildAdminApi();
export const GET = api.families;
