import { buildHandlers } from "@/server/services/handlers";

// GET /api/orders/<id>/invoice: PDF invoice of the signed-in customer's own paid order
export const GET = buildHandlers().invoiceGet;
