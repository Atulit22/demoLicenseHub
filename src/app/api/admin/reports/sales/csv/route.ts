import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/reports/sales/csv?from=YYYY-MM-DD&to=YYYY-MM-DD (reports:read): one row per paid order
export const GET = buildAdminApi().salesCsv;
