import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/product-imports/<id>/rollback (catalogue:delete): delete the untouched draft products an import created; audited
const api = buildAdminApi();
export const POST = api.productImportRollbackPost;
