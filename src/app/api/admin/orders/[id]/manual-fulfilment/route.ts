import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/orders/<id>/manual-fulfilment (orders:manage): the team's manual fulfilment of a PAID order, with no stored licence key.
// { action: "note" | "processing" | "fulfil", note?, activationRequired?, confirm? }. Audited. "fulfil" needs confirm: true and an explicit
// activationRequired; it records that the team delivered the licence by email. Nothing here sends or stores a licence key.
const api = buildAdminApi();
export const POST = api.manualFulfilmentPost;
