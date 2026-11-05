import { buildHandlers } from "@/server/services/handlers";

// POST /api/orders/<id>/cancel: the signed-in customer cancels their own unpaid order; anyone else's is a 404
export const POST = buildHandlers().orderCancelPost;
