// Turns a request's cookies into a Session (or null). This is the only place a session is established from
// a request; nothing in a body, query string or custom header can make a request "authenticated".
//
// A customer route looks only at the customer cookie. An administrator route looks at the administrator
// cookie first and, failing that, at the customer cookie, so that a signed-in customer who calls an admin API is
// answered 403 (authenticated, not allowed) rather than 401. With no cookie at all the database is not touched.

import type { PrismaClient } from "../db/prisma";
import { readSessionToken } from "./cookies";
import { resolveSession } from "./session";
import type { Audience, Session } from "./types";

export interface AuthenticateEnv {
  db: () => Promise<PrismaClient>;
  now: () => Date;
  secureCookies: boolean;
}

export async function authenticateRequest(request: Request, audience: Audience, env: AuthenticateEnv): Promise<Session | null> {
  if (audience === "admin") {
    const adminToken = readSessionToken(request, "admin", env.secureCookies);
    if (adminToken) {
      const admin = await resolveSession(await env.db(), adminToken, "admin", env.now());
      if (admin) return admin;
    }
  }
  const token = readSessionToken(request, "customer", env.secureCookies);
  return token ? resolveSession(await env.db(), token, "customer", env.now()) : null;
}
