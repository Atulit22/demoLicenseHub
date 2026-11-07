import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/orders/<id>/invoice (orders:read): the order's PDF invoice
export const GET = buildAdminApi().orderInvoiceGet;
