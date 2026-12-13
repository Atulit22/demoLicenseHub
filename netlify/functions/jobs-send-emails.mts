import { runScheduled } from "../../src/server/jobs/netlifyTrigger";

// Netlify Scheduled Function (UTC cron, published production deploys only). Calls POST /api/internal/jobs/sendEmails; see docs/NETLIFY.md.
const handler = async () => {
  await runScheduled("sendEmails");
};

export default handler;

export const config = { schedule: "*/5 * * * *" };
