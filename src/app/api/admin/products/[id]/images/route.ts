import { buildAdminApi } from "@/server/admin/api";

// /api/admin/products/<id>/images (catalogue:write): POST uploads an image (base64, PNG/JPEG/WebP, 2 MB), PATCH edits its alt text, role or
// rights record (changing rights also needs catalogue:approve), DELETE removes one by index. Rights are never assumed: see docs/IMAGES.md.
const api = buildAdminApi();
export const POST = api.productImagePost;
export const PATCH = api.productImagePatch;
export const DELETE = api.productImageDelete;
