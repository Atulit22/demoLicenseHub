import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/products/[id]/promote (catalogue:approve): reference -> commercial draft, in place. Body { confirm: <slug> }
const api = buildAdminApi();
export const POST = api.productPromotePost;
