import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/products/[id]/duplicate (catalogue:write): copies content into a new draft
const api = buildAdminApi();
export const POST = api.productDuplicatePost;
