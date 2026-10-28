import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / PATCH (catalogue:write) / DELETE (catalogue:delete, only when no family uses it)
const api = buildAdminApi();
export const GET = api.publisherGet;
export const PATCH = api.publisherPatch;
export const DELETE = api.publisherDelete;
