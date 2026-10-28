import { buildAuthHandlers } from "@/server/services/authHandlers";

// DEVELOPMENT ONLY: lists the verification / reset emails the development outbox "sent". 404 unless NODE_ENV is development.
export const GET = buildAuthHandlers().devOutbox;
