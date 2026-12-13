import { runScheduled } from "../../src/server/jobs/netlifyTrigger";

// Netlify Scheduled Function (UTC cron, published production deploys only). Calls POST /api/internal/jobs/alertOperators; see docs/NETLIFY.md.
const handler = async () => {
  await runScheduled("alertOperators");
};

export default handler;

export const config = { schedule: "1,16,31,46 * * * *" };
