import { loadConfig } from "@/server/commerce/config";
import { getDb } from "@/server/db/prisma";
import { pingDatabase } from "@/server/repositories/adminCommerce";

// GET /api/health: for the host's load balancer and uptime monitor. 200 when the database answers, 503 otherwise.
// States only (no versions, no hostnames, no secrets), never cached. Commerce being off is not a failure: it is reported, not alarmed.
export async function GET(): Promise<Response> {
  const started = Date.now();
  let database = false;
  try {
    database = await pingDatabase(await getDb());
  } catch {
    database = false;
  }
  const config = loadConfig(process.env);
  const body = { status: database ? "ok" : "degraded", database, commerce: config.enabled ? "open" : "closed", checkedInMs: Date.now() - started };
  return Response.json(body, { status: database ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
