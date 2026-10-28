import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / PATCH (catalogue:write) one product family
const api = buildAdminApi();
export const GET = api.familyGet;
export const PATCH = api.familyPatch;
