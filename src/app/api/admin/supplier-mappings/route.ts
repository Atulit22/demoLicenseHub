import { buildAdminApi } from "@/server/admin/api";

// GET (supplier:read) / POST (supplier:map) /api/admin/supplier-mappings
const api = buildAdminApi();
export const GET = api.mappings;
export const POST = api.mappingPost;
