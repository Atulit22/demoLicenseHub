import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/exceptions (orders:read): the operations exceptions queue
const api = buildAdminApi();
export const GET = api.exceptions;
