import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/customers (customers:read): paged, searchable, never includes credentials.
export const GET = buildAdminApi().customers;
