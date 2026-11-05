import { buildHandlers } from "@/server/services/handlers";

// GET /api/commerce/status { open }: public. Whether this deployment is taking orders, so the storefront can hide "Add to basket".
export const GET = buildHandlers().commerceStatus;
