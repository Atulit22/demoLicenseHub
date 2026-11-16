// Administrator-edited storefront menus (table NavigationOverride, one row). No row = the built-in menus in lib/navigation.config.ts. The value
// is validated on save AND on every read: a stored value that no longer validates is ignored (the built-in menus are used), never trusted.

import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction } from "../db/prisma";
import { fail, ok, type Result } from "../commerce/validation";
import { parseNavigationConfig } from "../../lib/navigationConfig";
import { PRIMARY_NAVIGATION, type NavItemConfig } from "../../lib/navigation.config";
import { appendAudit, type AuditActor } from "./adminAudit";

export const MAX_NAVIGATION_BYTES = 120_000;

export function parseNavigationBody(body: unknown): Result<{ menus: NavItemConfig[] }> {
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).some((k) => k !== "menus")) return fail('body must be { "menus": [...] }');
  const parsed = parseNavigationConfig((body as { menus?: unknown }).menus);
  if (!parsed.ok) return fail(...parsed.errors);
  if (JSON.stringify(parsed.value).length > MAX_NAVIGATION_BYTES) return fail("the menus are too large");
  return ok({ menus: parsed.value });
}

/** The administrator's menus, or null when none are stored (or the stored ones are not valid). */
export async function getNavigationOverride(db: Db): Promise<{ menus: NavItemConfig[]; updatedAt: Date; updatedBy: string | null } | null> {
  const row = await db.navigationOverride.findUnique({ where: { id: "default" } });
  if (!row) return null;
  const parsed = parseNavigationConfig(row.config);
  return parsed.ok ? { menus: parsed.value, updatedAt: row.updatedAt, updatedBy: row.updatedBy } : null;
}

export async function getEffectiveNavigation(db: Db): Promise<{ menus: NavItemConfig[]; source: "custom" | "built-in"; updatedAt: Date | null; updatedBy: string | null }> {
  const o = await getNavigationOverride(db);
  return o ? { menus: o.menus, source: "custom", updatedAt: o.updatedAt, updatedBy: o.updatedBy } : { menus: PRIMARY_NAVIGATION, source: "built-in", updatedAt: null, updatedBy: null };
}

export function saveNavigation(client: PrismaClient, actor: AuditActor, menus: NavItemConfig[]) {
  return inTransaction(client, async (tx) => {
    await tx.navigationOverride.upsert({ where: { id: "default" }, create: { id: "default", config: menus as never, updatedBy: actor.adminEmail }, update: { config: menus as never, updatedBy: actor.adminEmail } });
    await appendAudit(tx, actor, { action: "navigation.update", entityType: "NavigationOverride", entityId: "default", metadata: { menus: menus.length, items: menus.reduce((n, m) => n + m.categoryLinks.length + m.sections.reduce((k, s) => k + s.items.length, 0), 0) } });
    return { saved: true };
  });
}

export function resetNavigation(client: PrismaClient, actor: AuditActor) {
  return inTransaction(client, async (tx) => {
    const { count } = await tx.navigationOverride.deleteMany({ where: { id: "default" } });
    if (count > 0) await appendAudit(tx, actor, { action: "navigation.reset", entityType: "NavigationOverride", entityId: "default", metadata: {} });
    return { reset: count > 0 };
  });
}
