// The operations exceptions queue (minimal E1): problems that need a person. `raiseException` is idempotent on `dedupeKey`, so a job that
// detects the same problem every minute makes one row. Resolution is recorded with who and why; the administrator's resolution is also
// audited. Details carry counts and ids only, never a key, token or card detail.

import { inTransaction, type Db, type PrismaClient } from "../db/prisma";
import { appendAudit, type AuditActor } from "./adminAudit";
import { paged, skipTake, type Paged, type PageRequest } from "../admin/paging";
import { safeMetadata } from "../admin/audit";

export interface ExceptionDraft {
  type: string;
  severity: "warning" | "critical";
  summary: string;
  orderId?: string | null;
  paymentId?: string | null;
  detail?: Record<string, unknown>;
  /** One open problem, however many times it is detected. */
  dedupeKey: string;
}

export interface ExceptionRow {
  id: string;
  type: string;
  severity: string;
  status: "open" | "resolved";
  summary: string;
  orderId: string | null;
  paymentId: string | null;
  detail: unknown;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}

const rowSelect = { id: true, type: true, severity: true, status: true, summary: true, orderId: true, paymentId: true, detail: true, createdAt: true, resolvedAt: true, resolvedBy: true, resolutionNote: true } as const;

/** Records the problem. Returns false when this exact problem is already on record (open or resolved): it is not raised twice. */
export async function raiseException(db: Db, d: ExceptionDraft): Promise<boolean> {
  if (await db.opsException.findUnique({ where: { dedupeKey: d.dedupeKey }, select: { id: true } })) return false;
  try {
    await db.opsException.create({
      data: { type: d.type, severity: d.severity, summary: d.summary.slice(0, 900), orderId: d.orderId ?? null, paymentId: d.paymentId ?? null, detail: safeMetadata(d.detail) as never, dedupeKey: d.dedupeKey },
      select: { id: true },
    });
    return true;
  } catch (e) {
    // a concurrent detection won the race for the unique key
    if ((e as { code?: string }).code === "P2002") return false;
    throw e;
  }
}

export type ResolveOutcome = "resolved" | "already" | "not_found";

/** The system closes an exception whose cause fixed itself (a retry succeeded, the refund completed). No audit row: it is not an administrator. */
export async function resolveBySystem(db: Db, dedupeKey: string, note: string, now: Date): Promise<ResolveOutcome> {
  const row = await db.opsException.findUnique({ where: { dedupeKey }, select: { id: true, status: true } });
  if (!row) return "not_found";
  if (row.status === "resolved") return "already";
  const r = await db.opsException.updateMany({ where: { id: row.id, status: "open" }, data: { status: "resolved", resolvedAt: now, resolvedBy: "system", resolutionNote: note.slice(0, 300) } });
  return r.count === 1 ? "resolved" : "already";
}

/** An administrator closes an exception, with a reason, and it is audited in the same transaction. */
export function resolveByAdmin(client: PrismaClient, actor: AuditActor, id: string, note: string, now: Date): Promise<ResolveOutcome> {
  return inTransaction(client, async (tx) => {
    const row = await tx.opsException.findUnique({ where: { id }, select: { id: true, status: true, type: true, orderId: true } });
    if (!row) return "not_found";
    if (row.status === "resolved") return "already";
    const r = await tx.opsException.updateMany({ where: { id, status: "open" }, data: { status: "resolved", resolvedAt: now, resolvedBy: `admin:${actor.adminId}`, resolutionNote: note.slice(0, 300) } });
    if (r.count !== 1) return "already";
    await appendAudit(tx, actor, { action: "exception.resolve", entityType: "OpsException", entityId: id, metadata: { type: row.type, orderId: row.orderId, note } });
    return "resolved";
  });
}

export async function listExceptions(db: Db, f: { status?: "open" | "resolved" }, page: PageRequest): Promise<Paged<ExceptionRow>> {
  const where = f.status ? { status: f.status } : {};
  const [rows, total] = await Promise.all([
    db.opsException.findMany({ where, orderBy: [{ status: "asc" }, { createdAt: "desc" }, { id: "desc" }], ...skipTake(page), select: rowSelect }),
    db.opsException.count({ where }),
  ]);
  return paged(rows, total, page);
}

export const countOpenExceptions = (db: Db): Promise<number> => db.opsException.count({ where: { status: "open" } });
