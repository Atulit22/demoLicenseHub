import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/licences (licences:read): inventory, never the keys
const api = buildAdminApi();
export const GET = api.licences;
