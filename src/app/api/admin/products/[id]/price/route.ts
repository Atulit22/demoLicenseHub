import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/products/<id>/price (pricing:write): Tresbizz price of one currency; the basis is set by the server.
const api = buildAdminApi();
export const POST = api.productPricePost;
