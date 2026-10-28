import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/register { email, name, password }: creates a customer account and signs them in. Not a commerce operation.
export const POST = buildAuthHandlers().register;
