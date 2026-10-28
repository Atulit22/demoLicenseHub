// Authentication for the administration PAGES (server components). The same rule as the API: the session cookie is
// validated against the database on every render, the account must still be active, and a permission is checked
// before any data is read. A page never decides who the administrator is from anything but the cookie.

import { cache } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { permissionsOf, sessionHasPermission } from "../auth/permissions";
import { authenticateRequest } from "../auth/authenticate";
import type { AdminSession, Permission } from "../auth/types";
import { loadConfig } from "../commerce/config";
import { getDb } from "../db/prisma";
import { loadMe, type Me, type ReadCtx } from "./queries";

export interface PageCtx extends ReadCtx {
  me: Me;
  permissions: readonly Permission[];
}

/** The signed-in administrator for this request, or null. Resolved once per request however many components ask. */
export const getAdminPageContext = cache(async (): Promise<PageCtx | null> => {
  // An administrator page is always rendered per request: nothing about it may be prerendered or prefetched (it reads the
  // session and the clock).
  await connection();
  const h = await headers();
  const config = loadConfig(process.env);
  const request = new Request("http://internal.invalid/", { headers: { cookie: h.get("cookie") ?? "" } });
  const now = new Date();
  const db = getDb();
  const session = await authenticateRequest(request, "admin", { db: async () => db, now: () => now, secureCookies: config.secureCookies });
  if (!session || session.kind !== "admin") return null;
  const me = await loadMe(db, session as AdminSession);
  if (!me) return null;
  return { db, now, env: process.env, session: { ...(session as AdminSession), role: me.role }, me, permissions: permissionsOf(me.role) };
});

export const can = (ctx: PageCtx, permission: Permission): boolean => sessionHasPermission(ctx.session, permission);
