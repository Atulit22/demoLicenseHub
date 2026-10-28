import { buildAdminApi } from "@/server/admin/api";

// GET (customers:read) / PATCH (customers:manage): suspend or reinstate
const api = buildAdminApi();
export const GET = api.customerGet;
export const PATCH = api.customerPatch;
