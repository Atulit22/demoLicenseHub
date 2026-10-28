import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / POST (catalogue:write) /api/admin/subcategories
const api = buildAdminApi();
export const GET = api.subcategories;
export const POST = api.subcategoryPost;
