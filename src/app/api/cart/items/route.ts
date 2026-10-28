import { buildHandlers } from "@/server/services/handlers";

// POST /api/cart/items { variantId, quantity }: the price comes from the database; a body that includes one is rejected.
export const POST = buildHandlers().cartItemsPost;
