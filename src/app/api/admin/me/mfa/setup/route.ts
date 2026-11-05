import { buildAdminAccountHandlers } from "@/server/services/adminAccountHandlers";

// POST /api/admin/me/mfa/setup: starts two-step enrolment.
export const POST = buildAdminAccountHandlers().mfaSetup;
