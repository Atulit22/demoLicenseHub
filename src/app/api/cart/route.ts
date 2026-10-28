import { buildHandlers } from "@/server/services/handlers";

// GET    /api/cart   the caller's open server cart (customer session, or an `x-cart-token` header)
// POST   /api/cart   opens a cart; anonymous callers receive a token once
// DELETE /api/cart   empties it
// The browser basket (localStorage) is separate and keeps working. Every method answers 503 until ordering is open.
const h = buildHandlers();
export const GET = h.cartGet;
export const POST = h.cartCreate;
export const DELETE = h.cartClear;
