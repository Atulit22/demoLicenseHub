import { buildHandlers } from "@/server/services/handlers";

// GET /api/invoices/<signed token>: the PDF invoice of a paid order, for the link in the customer's confirmation email (no sign-in needed)
export const GET = buildHandlers().invoiceLinkGet;
