import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / POST (catalogue:write) /api/admin/categories
const api = buildAdminApi();
export const GET = api.categories;
export const POST = api.categoryPost;
