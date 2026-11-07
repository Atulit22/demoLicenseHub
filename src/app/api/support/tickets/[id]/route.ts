import { buildSupportHandlers } from "@/server/services/supportHandlers";

// GET /api/support/tickets/<id>: one of the caller's own tickets (404 otherwise), without staff-internal notes
const h = buildSupportHandlers();
export const GET = h.get;
