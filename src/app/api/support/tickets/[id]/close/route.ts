import { buildSupportHandlers } from "@/server/services/supportHandlers";

// POST /api/support/tickets/<id>/close {}
const h = buildSupportHandlers();
export const POST = h.close;
