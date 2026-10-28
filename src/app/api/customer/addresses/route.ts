import { buildAuthHandlers } from "@/server/services/authHandlers";

// GET  /api/customer/addresses  the signed-in customer's own addresses
// POST /api/customer/addresses  { kind, isDefault?, ...address }
const h = buildAuthHandlers();
export const GET = h.addressesGet;
export const POST = h.addressesPost;
