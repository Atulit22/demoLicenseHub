import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/support (support:read): support tickets, newest activity first
const api = buildAdminApi();
export const GET = api.supportTickets;
