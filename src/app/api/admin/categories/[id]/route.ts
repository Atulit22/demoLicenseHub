import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / PATCH (catalogue:write) / DELETE (catalogue:delete, only when empty)
const api = buildAdminApi();
export const GET = api.categoryGet;
export const PATCH = api.categoryPatch;
export const DELETE = api.categoryDelete;
