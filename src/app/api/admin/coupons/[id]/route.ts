import { buildAdminApi } from "@/server/admin/api";

// GET (coupons:read) / PATCH (coupons:manage) / DELETE (coupons:manage, only a code never used on an order)
const api = buildAdminApi();
export const GET = api.couponGet;
export const PATCH = api.couponPatch;
export const DELETE = api.couponDelete;
