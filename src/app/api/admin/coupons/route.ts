import { buildAdminApi } from "@/server/admin/api";

// GET (coupons:read) / POST (coupons:manage) /api/admin/coupons
const api = buildAdminApi();
export const GET = api.coupons;
export const POST = api.couponPost;
