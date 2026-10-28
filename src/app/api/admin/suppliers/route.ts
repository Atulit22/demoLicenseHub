import { buildAdminApi } from "@/server/admin/api";

// GET (supplier:read) / POST (supplier:write) /api/admin/suppliers
const api = buildAdminApi();
export const GET = api.suppliers;
export const POST = api.supplierPost;
