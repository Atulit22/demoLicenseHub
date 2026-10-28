import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/orders (orders:read)
const api = buildAdminApi();
export const GET = api.orders;
