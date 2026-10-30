import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/licences/<id> (licences:read): one inventory record's metadata, never the key
const api = buildAdminApi();
export const GET = api.licenceGet;
