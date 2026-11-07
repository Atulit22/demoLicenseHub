import { buildSupportHandlers } from "@/server/services/supportHandlers";

// POST /api/support/tickets/<id>/messages { body }
const h = buildSupportHandlers();
export const POST = h.reply;
