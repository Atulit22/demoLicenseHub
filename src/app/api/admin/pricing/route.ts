import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/pricing (pricing:read): selling price, publisher reference price and supplier cost, kept apart
const api = buildAdminApi();
export const GET = api.pricing;
