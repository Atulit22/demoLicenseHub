// Operator alerts that need no customer action: low stock, new support tickets, and a scheduled job that has stopped (jobHeartbeat.ts). Both are emails through the outbox (so they are retried and
// never lost) plus, for stock, an entry on Admin > Exceptions. Neither email contains a customer's name, address or message, or any key.
//
//   low stock   once per product per crossing. The open `low_stock` exception IS the "already told" state: a product at or below its level with
//               no open exception is newly low (one exception, and one digest email for all newly low products); when the product is back
//               above its level the exception is closed by the system, so the next fall alerts again. No schema is involved.
//   tickets     one email per ticket opened in the last 3 days (so enabling this on an old install does not flood anyone), deduplicated by
//               the outbox key `ticket_alert:<ticketId>:<recipient>`. A reply on an old ticket is not a new ticket and sends nothing.
//
// Recipients: stock alerts go to OPS_ALERT_EMAIL; ticket alerts to SUPPORT_ALERT_EMAIL, else OPS_ALERT_EMAIL. With neither set the job still
// raises the stock exceptions and sends nothing.

import { createHash } from "node:crypto";
import { loadConfig, parseOpsAlertEmails } from "../commerce/config";
import { inTransaction } from "../db/prisma";
import { expiringStockAlertEmail, lowStockAlertEmail, newTicketAlertEmail } from "../mail/templates";
import { getBusinessSettings } from "../repositories/business";
import { announceExpiringStock } from "../repositories/expiryAlerts";
import { inventoryAlerts } from "../repositories/adminCommerce";
import { enqueueEmail } from "../repositories/emailOutbox";
import { raiseException } from "../repositories/opsExceptions";
import { checkJobHeartbeats } from "./jobHeartbeat";
import type { JobContext, JobSummary } from "./index";

export const LOW_STOCK_TYPE = "low_stock";
export const lowStockKeyPrefix = (variantId: string) => `${LOW_STOCK_TYPE}:${variantId}:`;
export const LICENCE_EXPIRING_TYPE = "licence_expiring";
export const TICKET_ALERT_WINDOW_MS = 3 * 24 * 3_600_000;
const digest = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 8);
const MAX_TICKETS_PER_RUN = 50;

export async function alertOperators(ctx: JobContext): Promise<JobSummary> {
  const stock = await alertLowStock(ctx);
  const tickets = await alertNewTickets(ctx);
  const expiring = await alertExpiringStock(ctx);
  const heartbeat = await checkJobHeartbeats(ctx, [
    { name: "sendEmails", expectEveryMs: 60_000 },
    { name: "releaseExpiredReservations", expectEveryMs: 60_000 },
    { name: "settleStalePayments", expectEveryMs: 5 * 60_000 },
    { name: "checkIntegrity", expectEveryMs: 60 * 60_000 },
    { name: "reconcilePayments", expectEveryMs: 60 * 60_000 },
  ]);
  return { ...stock, ...tickets, ...expiring, ...heartbeat };
}

/**
 * Unsold keys approaching (or past) their SUPPLIER-CONFIRMED expiry, within the configured warning period (Admin > Settings, default 30 days). Each key is
 * announced once per (warning period, recorded expiry): see repositories/expiryAlerts.ts. One exception per product (critical when no other unsold key
 * remains sellable), one digest email to the operations mailbox. With no mailbox configured the exceptions are still raised. No key, no estimated date.
 */
async function alertExpiringStock(ctx: JobContext): Promise<JobSummary> {
  const now = ctx.now();
  const config = loadConfig(ctx.env);
  const { expiryWarningDays } = await getBusinessSettings(ctx.db);
  let products = 0;
  let keys = 0;
  let queued = 0;
  await inTransaction(ctx.db, async (tx) => {
    products = keys = queued = 0; // the transaction can be retried
    const rows = await announceExpiringStock(tx, now, expiryWarningDays);
    if (rows.length === 0) return;
    products = rows.length;
    for (const r of rows) {
      keys += r.expiring + r.expired;
      const what = [
        r.expiring > 0 ? `${r.expiring} unsold key${r.expiring === 1 ? "" : "s"} expire within ${expiryWarningDays} days` : null,
        r.expired > 0 ? `${r.expired} unsold key${r.expired === 1 ? " has" : "s have"} expired and cannot be sold` : null,
      ].filter(Boolean).join("; ");
      await raiseException(tx, {
        type: LICENCE_EXPIRING_TYPE,
        severity: r.sellableBeyond === 0 ? "critical" : "warning",
        summary: `${r.name}${r.variantLabel ? ` (${r.variantLabel})` : ""}: ${what}. ${r.sellableBeyond === 0 ? "No other unsold keys remain." : `${r.sellableBeyond} other unsold key${r.sellableBeyond === 1 ? "" : "s"} remain.`} Ask the supplier for replacements under Admin > Inventory.`,
        detail: { variantId: r.variantId, expiring: r.expiring, expired: r.expired, sellableBeyond: r.sellableBeyond, earliestExpiresAt: r.earliestExpiresAt.toISOString(), periodDays: expiryWarningDays },
        dedupeKey: `${LICENCE_EXPIRING_TYPE}:${r.variantId}:${now.getTime()}`,
      });
    }
    const mail = expiringStockAlertEmail(rows, config.siteUrl, expiryWarningDays);
    for (const to of config.opsAlertEmails) {
      if (await enqueueEmail(tx, { template: "licence_expiring_alert", to, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `licence_expiring_alert:${now.getTime()}:${digest(to)}` }, now)) queued++;
    }
  });
  return { expiringProducts: products, expiringKeys: keys, expiringEmailsQueued: queued };
}

async function alertLowStock(ctx: JobContext): Promise<JobSummary> {
  const now = ctx.now();
  const config = loadConfig(ctx.env);
  const low = await inventoryAlerts(ctx.db, 1000, now);
  const lowIds = new Set(low.map((a) => a.variantId));

  const open = await ctx.db.opsException.findMany({ where: { type: LOW_STOCK_TYPE, status: "open" }, select: { dedupeKey: true } });
  const alreadyOpen = new Set(open.map((e) => e.dedupeKey.split(":")[1]));

  let resolved = 0;
  for (const e of open) {
    if (lowIds.has(e.dedupeKey.split(":")[1])) continue;
    const r = await ctx.db.opsException.updateMany({ where: { dedupeKey: e.dedupeKey, status: "open" }, data: { status: "resolved", resolvedAt: now, resolvedBy: "system", resolutionNote: "stock is back above the low-stock level" } });
    resolved += r.count;
  }

  const fresh = low.filter((a) => !alreadyOpen.has(a.variantId));
  if (fresh.length === 0) return { lowProducts: low.length, lowNewlyRaised: 0, lowResolved: resolved, lowEmailsQueued: 0 };

  let queued = 0;
  await inTransaction(ctx.db, async (tx) => {
    queued = 0; // the transaction can be retried
    for (const a of fresh) {
      await raiseException(tx, {
        type: LOW_STOCK_TYPE,
        severity: a.available === 0 ? "critical" : "warning",
        summary: `${a.name}${a.variantLabel ? ` (${a.variantLabel})` : ""} is ${a.available === 0 ? "out of stock" : `low on stock (${a.available} key${a.available === 1 ? "" : "s"} available)`}. Add licence keys under Admin > Licences. This closes itself when stock is back above the level.`,
        detail: { variantId: a.variantId, available: a.available },
        dedupeKey: `${lowStockKeyPrefix(a.variantId)}${now.getTime()}`,
      });
    }
    const mail = lowStockAlertEmail(fresh, config.siteUrl);
    for (const to of config.opsAlertEmails) {
      if (await enqueueEmail(tx, { template: "low_stock_alert", to, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `low_stock_alert:${now.getTime()}:${digest(to)}` }, now)) queued++;
    }
  });
  return { lowProducts: low.length, lowNewlyRaised: fresh.length, lowResolved: resolved, lowEmailsQueued: queued };
}

async function alertNewTickets(ctx: JobContext): Promise<JobSummary> {
  const now = ctx.now();
  const config = loadConfig(ctx.env);
  const support = parseOpsAlertEmails(ctx.env.SUPPORT_ALERT_EMAIL).emails;
  const recipients = support.length > 0 ? support : config.opsAlertEmails;
  if (recipients.length === 0) return { ticketsNotified: 0, ticketAlertsNotConfigured: 1 };

  const tickets = await ctx.db.supportTicket.findMany({
    where: { createdAt: { gte: new Date(now.getTime() - TICKET_ALERT_WINDOW_MS) }, status: "open" },
    orderBy: { createdAt: "asc" },
    take: MAX_TICKETS_PER_RUN,
    select: { id: true, number: true, category: true, refundRequest: { select: { id: true } }, licenceReport: { select: { id: true } } },
  });
  let notified = 0;
  for (const t of tickets) {
    const mail = newTicketAlertEmail({ number: t.number, category: t.category, refundRequest: t.refundRequest !== null, licenceReport: t.licenceReport !== null }, config.siteUrl);
    let any = false;
    for (const to of recipients) {
      if (await enqueueEmail(ctx.db, { template: "ticket_alert", to, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `ticket_alert:${t.id}:${digest(to)}` }, now)) any = true;
    }
    if (any) notified++;
  }
  return { ticketsNotified: notified, ticketAlertsNotConfigured: 0 };
}
