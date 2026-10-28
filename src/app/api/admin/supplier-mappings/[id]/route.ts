import { buildAdminApi } from "@/server/admin/api";

// GET (supplier:read) / PATCH (supplier:map) /api/admin/supplier-mappings/<id>
const api = buildAdminApi();
export const GET = api.mappingGet;
export const PATCH = api.mappingPatch;
