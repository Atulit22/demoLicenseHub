import { buildHandlers } from "@/server/services/handlers";

// POST /api/customers: administrator-only. Public registration waits for the authentication phase.
export const POST = buildHandlers().customersPost;
