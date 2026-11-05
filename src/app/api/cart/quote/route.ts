import { buildHandlers } from "@/server/services/handlers";

// POST /api/cart/quote { countryCode }: the signed-in customer's cart priced with tax for that billing country. Writes nothing.
export const POST = buildHandlers().cartQuote;
