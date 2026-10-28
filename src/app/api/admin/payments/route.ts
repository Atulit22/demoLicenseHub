import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/payments (payments:read): read-only
const api = buildAdminApi();
export const GET = api.payments;
