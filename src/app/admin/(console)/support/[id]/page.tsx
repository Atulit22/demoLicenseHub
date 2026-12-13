import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AuditHistory } from "../../_lib/AuditHistory";
import { LicenceReportDecision, RefundDecision, SupportReply } from "@/components/admin/SupportControls";
import { Badge, KV, LinkCell, Notice, PageHead, Panel, StatusBadge, TableSkeleton } from "@/components/admin/ui";
import { formatDateTime, formatMoney, humanize } from "@/lib/admin/format";
import { cx } from "@/lib/cx";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Support request" };

export default function SupportTicketPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={8} label="Loading the support request" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("support:read", async (ctx) => {
    const t = await q.supportTicketDetail(ctx, id);
    if (!t) notFound();
    const canManage = can(ctx, "support:manage");
    const rr = t.refundRequestDetail;
    const lr = t.licenceReportDetail;
    return (
      <>
        <PageHead back={{ href: "/admin/support", label: "Support" }} title={t.subject} description={<span className="font-mono">{t.number}</span>} />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <Panel title="Conversation">
              <ol className="space-y-3">
                {t.messages.map((m) => (
                  <li key={m.id} className={cx("rounded-store-sm border px-3 py-2", m.internal ? "border-warning/40 bg-warning-soft" : m.author === "staff" ? "border-info/30 bg-info-soft" : "border-line bg-surface")}>
                    <p className="text-[11px] text-fg-muted"><span className="font-medium text-fg">{m.author === "staff" ? m.authorName : t.customer.email}</span> · {formatDateTime(m.createdAt)}{m.internal && <> · <strong>internal note</strong></>}</p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-[13px]">{m.body}</p>
                  </li>
                ))}
              </ol>
            </Panel>
            {canManage ? (
              <Panel title="Reply">
                <SupportReply ticketId={t.id} status={t.status} />
              </Panel>
            ) : (
              <Notice tone="info">You can read support requests but not reply (support:manage).</Notice>
            )}
            {t.history && t.history.length > 0 && <AuditHistory rows={t.history} />}
          </div>
          <div className="space-y-4">
            <Panel title="Details">
              <KV columns={1} items={[
                { label: "Status", value: <StatusBadge value={t.status} /> },
                { label: "Topic", value: humanize(t.category) },
                { label: "Customer", value: <LinkCell href={`/admin/customers/${t.customer.id}`}>{t.customer.email}</LinkCell> },
                { label: "Order", value: t.orderInfo ? <span><LinkCell href={`/admin/orders/${t.orderInfo.id}`}><span className="font-mono">{t.orderInfo.orderNumber}</span></LinkCell> · {formatMoney(t.orderInfo.totalCents, t.orderInfo.currency)} · {humanize(t.orderInfo.paymentStatus)}</span> : "None" },
                { label: "Opened", value: formatDateTime(t.createdAt) },
              ]} />
            </Panel>
            {lr && (
              <Panel title="Reported licence key">
                <KV columns={1} items={[
                  { label: "State", value: <Badge tone={lr.status === "open" ? "warning" : lr.status === "replaced" || lr.status === "invalidated" ? "success" : "neutral"}>{humanize(lr.status)}</Badge> },
                  { label: "Product", value: lr.productName },
                  { label: "Key record", value: <span className="font-mono text-xs">{lr.licence.id}</span> },
                  { label: "Key state", value: humanize(lr.licence.status) },
                  { label: "Supplier", value: lr.licence.supplier ?? "Not recorded" },
                  { label: "Import batch", value: lr.licence.batch ? <LinkCell href={`/admin/licences/batches/${lr.licence.batch.id}`}>{lr.licence.batch.purchaseReference ?? lr.licence.batch.sourceName ?? "Batch"}</LinkCell> : "Not recorded" },
                  ...(lr.decisionNote ? [{ label: "Decision note", value: lr.decisionNote }] : []),
                ]} />
                <p className="mt-3 text-xs text-fg-muted">The key itself is never shown here. Use the supplier and batch details above to claim a credit or replacement from the supplier.</p>
                {lr.status === "open" && (can(ctx, "licences:manage") && canManage ? (
                  <div className="mt-4 border-t border-line pt-4">
                    <LicenceReportDecision ticketId={t.id} replacementAvailable={lr.replacementAvailable} candidates={lr.replacementCandidates} />
                  </div>
                ) : (
                  <Notice tone="info">Deciding a licence report needs licences:manage and support:manage.</Notice>
                ))}
              </Panel>
            )}
            {rr && (
              <Panel title="Refund request">
                <KV columns={1} items={[
                  { label: "State", value: <Badge tone={rr.status === "pending" ? "warning" : rr.status === "approved" ? "success" : "neutral"}>{humanize(rr.status)}</Badge> },
                  { label: "For", value: rr.orderItem ? `${rr.orderItem.productName} (${t.orderInfo ? formatMoney(rr.orderItem.totalCents, t.orderInfo.currency) : ""})` : "The whole order" },
                  { label: "Reason", value: humanize(rr.reason) },
                  ...(rr.refund ? [{ label: "Refund", value: `${formatMoney(rr.refund.amountCents, rr.refund.currency)} · ${humanize(rr.refund.status)}` }] : []),
                  ...(rr.decisionNote ? [{ label: "Decision note", value: rr.decisionNote }] : []),
                ]} />
                {rr.status === "pending" && canManage && t.refundable && t.orderInfo && (
                  <div className="mt-4 border-t border-line pt-4">
                    {t.refundable.refundableCents === 0 ? (
                      <Notice tone="warning">Nothing remains refundable on this payment. Decline the request with an explanation.</Notice>
                    ) : null}
                    <RefundDecision ticketId={t.id} suggestedCents={t.refundable.suggestedCents} maxCents={t.refundable.refundableCents} currency={t.orderInfo.currency} canRefund={can(ctx, "refunds:process") && t.refundable.refundableCents > 0} revealed={t.refundable.revealed} />
                  </div>
                )}
                {rr.status === "pending" && !t.orderInfo?.paidPaymentId && <Notice tone="warning">The order has no settled payment, so it cannot be refunded.</Notice>}
              </Panel>
            )}
          </div>
        </div>
      </>
    );
  });
}
