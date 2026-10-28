import { buildHandlers } from "@/server/services/handlers";

// GET /api/orders/<id>: the signed-in customer's own order; anyone else's is a 404.
export const GET = buildHandlers().orderGet;
