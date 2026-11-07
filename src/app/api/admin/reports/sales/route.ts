import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD (reports:read)
export const GET = buildAdminApi().salesReport;
