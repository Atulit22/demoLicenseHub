import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/supplier-mappings/<id>/costs (pricing:write): appends to the supplier's cost history
const api = buildAdminApi();
export const POST = api.mappingCostPost;
