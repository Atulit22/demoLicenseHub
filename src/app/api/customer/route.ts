import { buildAuthHandlers } from "@/server/services/authHandlers";

// GET   /api/customer  the signed-in customer's profile
// PATCH /api/customer  { name?, phone?, countryCode? }: nothing else can be changed here (role, status, verification...)
const h = buildAuthHandlers();
export const GET = h.profileGet;
export const PATCH = h.profilePatch;
