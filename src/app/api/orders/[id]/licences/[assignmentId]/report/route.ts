import { buildSupportHandlers } from "@/server/services/supportHandlers";

// POST /api/orders/<id>/licences/<assignmentId>/report { description }: report a licence key that does not work (opens a support ticket)
const h = buildSupportHandlers();
export const POST = h.reportLicence;
