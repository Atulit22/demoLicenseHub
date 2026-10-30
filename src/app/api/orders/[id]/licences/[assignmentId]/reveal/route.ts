import { buildHandlers } from "@/server/services/handlers";

// POST /api/orders/<id>/licences/<assignmentId>/reveal: the only endpoint that returns a key. Owner-only, rate-limited, audited.
export const POST = buildHandlers().licenceReveal;
