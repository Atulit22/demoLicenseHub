import { buildAdminApi } from "@/server/admin/api";

// GET (supplier:read) / PATCH (supplier:write) one supplier
const api = buildAdminApi();
export const GET = api.supplierGet;
export const PATCH = api.supplierPatch;
