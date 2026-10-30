import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/products/[id]/demote (catalogue:approve): back to reference, only while nothing depends on it. Body { confirm: <slug> }
const api = buildAdminApi();
export const POST = api.productDemotePost;
