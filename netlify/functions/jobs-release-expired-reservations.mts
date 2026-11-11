import { runScheduled } from "../../src/server/jobs/netlifyTrigger";

// Netlify Scheduled Function (UTC cron, published production deploys only). Calls POST /api/internal/jobs/releaseExpiredReservations; see docs/NETLIFY.md.
const handler = async () => {
  await runScheduled("releaseExpiredReservations");
};

export default handler;

export const config = { schedule: "* * * * *" };
