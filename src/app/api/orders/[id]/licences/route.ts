import { buildHandlers } from "@/server/services/handlers";

// GET /api/orders/<id>/licences: the licences on the signed-in customer's own order. Never a key.
export const GET = buildHandlers().licencesGet;
