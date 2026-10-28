import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/configuration (settings:read): states only, never secret values
const api = buildAdminApi();
export const GET = api.configuration;
