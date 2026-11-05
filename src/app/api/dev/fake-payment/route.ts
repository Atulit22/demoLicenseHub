import { buildHandlers } from "@/server/services/handlers";

// DEVELOPMENT ONLY: the fake payment provider's hosted page reports its outcome here. 404 in production and with any other provider.
export const POST = buildHandlers().devFakePayment;
