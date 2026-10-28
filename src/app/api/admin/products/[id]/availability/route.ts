import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/products/<id>/availability (catalogue:write): only as far as the domain rules allow.
const api = buildAdminApi();
export const POST = api.productAvailabilityPost;
