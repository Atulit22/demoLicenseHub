import { buildSupportHandlers } from "@/server/services/supportHandlers";

// GET: the signed-in customer's support requests. POST: open one (optionally a refund request for a paid order).
const h = buildSupportHandlers();
export const GET = h.list;
export const POST = h.open;
