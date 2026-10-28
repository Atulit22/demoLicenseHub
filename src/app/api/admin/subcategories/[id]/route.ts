import { buildAdminApi } from "@/server/admin/api";

// PATCH (catalogue:write) / DELETE (catalogue:delete, only when no family uses it)
const api = buildAdminApi();
export const PATCH = api.subcategoryPatch;
export const DELETE = api.subcategoryDelete;
