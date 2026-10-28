import { buildAuthHandlers } from "@/server/services/authHandlers";

// PATCH  /api/customer/addresses/<id>   DELETE /api/customer/addresses/<id>: only the owner's address; anything else is 404.
const h = buildAuthHandlers();
export const PATCH = h.addressPatch;
export const DELETE = h.addressDelete;
