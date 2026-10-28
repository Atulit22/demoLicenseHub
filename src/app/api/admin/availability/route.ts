import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/availability (catalogue:read)
const api = buildAdminApi();
export const GET = api.availability;
