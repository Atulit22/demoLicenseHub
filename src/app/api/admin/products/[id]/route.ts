import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / PATCH (catalogue:write) one product. Status 'active' also needs catalogue:approve.
const api = buildAdminApi();
export const GET = api.productGet;
export const PATCH = api.productPatch;
