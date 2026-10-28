import { buildAuthHandlers } from "@/server/services/authHandlers";

// POST /api/auth/login { email, password }. Optional header `x-cart-token` merges that anonymous cart into the account.
export const POST = buildAuthHandlers().login;
