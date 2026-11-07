import { buildAdminApi } from "@/server/admin/api";

// GET (support:read) / PATCH { status } (support:manage) /api/admin/support/<id>
const api = buildAdminApi();
export const GET = api.supportTicketGet;
export const PATCH = api.supportTicketPatch;
