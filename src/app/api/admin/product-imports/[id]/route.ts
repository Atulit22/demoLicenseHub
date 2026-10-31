import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/product-imports/<id> (catalogue:read): one import and the products it created
const api = buildAdminApi();
export const GET = api.productImportGet;
