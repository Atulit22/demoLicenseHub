import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/product-imports (catalogue:write): inspect, preview or commit a bulk product import; GET lists the history (catalogue:read)
const api = buildAdminApi();
export const POST = api.productImportPost;
export const GET = api.productImports;
