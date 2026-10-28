// Audit history persistence. `appendAudit` is the only writer and the table only ever grows (a database trigger
// refuses UPDATE and DELETE, see migration 20261028000000_admin_audit). Every admin repository calls it inside the
// transaction that makes the change, so a change and its record commit or roll back together.

import type { Db } from "../db/prisma";
import { Prisma } from "../db/prisma";
import { safeMetadata, type AuditAction } from "../admin/audit";
import { paged, skipTake, type PageRequest, type Paged } from "../admin/paging";

/** Who is acting. Built by the API layer from the server-established session, never from a request body. */
export interface AuditActor {
  adminId: string;
  adminEmail: string;
  correlationId: string | null;
}

export interface AuditEntry {
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function appendAudit(db: Db, actor: AuditActor, entry: AuditEntry): Promise<void> {
  await db.adminAuditLog.create({
    data: {
      adminId: actor.adminId,
      adminEmail: actor.adminEmail,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      correlationId: actor.correlationId,
      metadata: safeMetadata(entry.metadata) as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
}

export interface AuditFilter {
  adminId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: Date;
  to?: Date;
}

export interface AuditRow {
  id: string;
  createdAt: Date;
  adminId: string;
  adminEmail: string;
  action: string;
  entityType: string;
  entityId: string | null;
  correlationId: string | null;
  metadata: unknown;
}

const auditSelect = { id: true, createdAt: true, adminId: true, adminEmail: true, action: true, entityType: true, entityId: true, correlationId: true, metadata: true } as const;

/** Newest first. `action` matches exactly or, when it ends in ".", as a prefix ("product." = every product action). */
export async function listAudit(db: Db, filter: AuditFilter, page: PageRequest): Promise<Paged<AuditRow>> {
  const where: Prisma.AdminAuditLogWhereInput = {
    ...(filter.adminId ? { adminId: filter.adminId } : {}),
    ...(filter.action ? (filter.action.endsWith(".") ? { action: { startsWith: filter.action } } : { action: filter.action }) : {}),
    ...(filter.entityType ? { entityType: filter.entityType } : {}),
    ...(filter.entityId ? { entityId: filter.entityId } : {}),
    ...(filter.from || filter.to ? { createdAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } } : {}),
  };
  const [items, total] = await Promise.all([
    db.adminAuditLog.findMany({ where, select: auditSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(page) }),
    db.adminAuditLog.count({ where }),
  ]);
  return paged(items, total, page);
}

/** The most recent records for one entity, for the "history" panel of a detail page. */
export const recentAuditFor = (db: Db, entityType: string, entityId: string, take = 10): Promise<AuditRow[]> =>
  db.adminAuditLog.findMany({ where: { entityType, entityId }, select: auditSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take });

/** Distinct values for the audit screen's filter menus. Bounded: the action and entity-type vocabularies are small. */
export async function auditFilterOptions(db: Db): Promise<{ actions: string[]; entityTypes: string[]; admins: { id: string; email: string }[] }> {
  const [actions, entityTypes, admins] = await Promise.all([
    db.adminAuditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" }, take: 200 }),
    db.adminAuditLog.findMany({ distinct: ["entityType"], select: { entityType: true }, orderBy: { entityType: "asc" }, take: 100 }),
    db.adminUser.findMany({ select: { id: true, email: true }, orderBy: { email: "asc" }, take: 200 }),
  ]);
  return { actions: actions.map((a) => a.action), entityTypes: entityTypes.map((e) => e.entityType), admins };
}
