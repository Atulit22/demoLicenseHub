import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/products (catalogue:read): paged, filtered, sorted
const api = buildAdminApi();
export const GET = api.products;
