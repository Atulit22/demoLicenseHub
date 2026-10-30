import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/products/[id]/own-stock (supplier:map + supplier:write): internal supplier + mapping. Body { attestation: true }
const api = buildAdminApi();
export const POST = api.ownStockPost;
