import { runScheduled } from "../../src/server/jobs/netlifyTrigger";

// Netlify Scheduled Function (UTC cron, published production deploys only). Calls POST /api/internal/jobs/settleStalePayments; see docs/NETLIFY.md.
const handler = async () => {
  await runScheduled("settleStalePayments");
};

export default handler;

export const config = { schedule: "7,17,27,37,47,57 * * * *" };
