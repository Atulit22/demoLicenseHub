import { runScheduled } from "../../src/server/jobs/netlifyTrigger";

// Netlify Scheduled Function (UTC cron, published production deploys only). Calls POST /api/internal/jobs/reconcilePayments; see docs/NETLIFY.md.
// Read-only towards Stripe and PayPal: it compares and raises exceptions (docs/PAYMENTS-RECONCILIATION.md).
const handler = async () => {
  await runScheduled("reconcilePayments");
};

export default handler;

export const config = { schedule: "22 * * * *" };
