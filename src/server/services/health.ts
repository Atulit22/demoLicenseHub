// GET /api/health: for the host's load balancer and uptime monitor. 200 when the database answers, 503 otherwise.
// States only (no versions, no hostnames, no secrets), never cached. Commerce being off is not a failure: it is reported, not alarmed.

import { loadConfig } from "../commerce/config";
import { defaultDeps } from "../commerce/http";
import { pingDatabase } from "../repositories/adminCommerce";

export async function health(): Promise<Response> {
  const started = Date.now();
  let database = false;
  try {
    database = await pingDatabase(await defaultDeps().db());
  } catch {
    database = false;
  }
  const body = { status: database ? "ok" : "degraded", database, commerce: loadConfig(process.env).enabled ? "open" : "closed", checkedInMs: Date.now() - started };
  return Response.json(body, { status: database ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
