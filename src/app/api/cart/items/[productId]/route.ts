import { buildHandlers } from "@/server/services/handlers";

// PATCH  /api/cart/items/<productId> { quantity }   DELETE /api/cart/items/<productId>
const h = buildHandlers();
export const PATCH = h.cartItemPatch;
export const DELETE = h.cartItemDelete;
