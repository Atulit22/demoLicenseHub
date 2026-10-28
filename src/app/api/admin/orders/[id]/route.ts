import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/orders/<id> (orders:read): the order as it was sold
const api = buildAdminApi();
export const GET = api.orderGet;
