import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ApproveFulfilmentControl, ManualFulfilmentPanel, OrderCancelControl } from "@/components/admin/OrderControls";
import { OrderEmailStages } from "@/components/admin/OrderEmailStages";
import { RefundPanel } from "@/components/admin/RefundPanel";
import { EmptyState, KV, Mono, Notice, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatBps, formatDateTime, formatMoney, humanize, orderStatusLabel } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Order" };

export default function OrderPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the order" />}>
      <Content params={params} />
    </Suspense>
  );
}

/** An address snapshot stored on the order. Read defensively: it is JSON written long ago and must never break the page. */
function Address({ value }: { value: unknown }) {
  if (!value || typeof value !== "object") return <span className="text-fg-subtle">None</span>;
  const a = value as Record<string, unknown>;
  const s = (k: string) => (typeof a[k] === "string" && a[k] ? (a[k] as string) : null);
  const lines = [s("name"), s("company"), s("line1"), s("line2"), [s("postalCode"), s("city")].filter(Boolean).join(" ") || null, s("region"), s("countryCode"), s("vatId") ? `VAT ID ${s("vatId")}` : null].filter(Boolean);
  return <address className="not-italic leading-relaxed">{lines.map((l) => <span key={l} className="block">{l}</span>)}</address>;
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("orders:read", async (ctx) => {
    const o = await q.orderDetail(ctx, id);
    if (!o) notFound();
    const canPayments = can(ctx, "payments:read");
    const canLicences = can(ctx, "licences:read");
    // Paid, nothing delivered yet: waiting for staff (manual fulfilment). Not shown once fulfilled, refunded or failed.
    const awaitingReview = o.paymentStatus === "paid" && (o.fulfilmentStatus === "unfulfilled" || o.fulfilmentStatus === "failed") && (o.status === "paid" || o.status === "processing");
    const approvable = can(ctx, "licences:manage") && awaitingReview;
    // What the staff member may select for each line. Loaded only when they can approve (needs licences:manage); inventory entries, never key values.
    const selectable = approvable ? await q.orderSelectableKeys(ctx, id) : [];
    // The customer emails as separate stages (payment receipt, the team's welcome email, the licence email), each with its own status.
    const emailStages = (await q.orderEmailStages(ctx, id)).map((e) => ({ template: e.template, label: e.label, status: e.status, outboxId: e.outboxId, attempts: e.attempts, queuedAt: e.queuedAt?.toISOString() ?? null, sentAt: e.sentAt?.toISOString() ?? null }));
    const canManageEmails = can(ctx, "orders:manage");
    const welcomable = ["paid", "processing", "fulfilled"].includes(o.status);
    const canManualFulfil = can(ctx, "orders:manage") && o.paymentStatus === "paid" && (o.status === "paid" || o.status === "processing" || o.fulfilmentStatus === "fulfilled");
    const refundInProgress = o.refunds.some((r) => r.status === "requested" || r.status === "processing");
    const cancellable = can(ctx, "orders:cancel") && o.status === "pending" && o.paymentStatus === "unpaid" && o.fulfilmentStatus === "unfulfilled" && !o.payments.some((p) => ["pending", "authorized", "paid"].includes(p.status));
    return (
      <>
        <PageHead
          back={{ href: "/admin/orders", label: "Orders" }}
          title={`Order ${o.orderNumber}`}
          description={<span className="flex flex-wrap items-center gap-1.5"><StatusBadge value={o.status} label={orderStatusLabel(o, o.refunds.some((r) => r.status === "requested" || r.status === "processing"))} /><StatusBadge value={o.paymentStatus} label={`Payment: ${humanize(o.paymentStatus)}`} /><StatusBadge value={o.fulfilmentStatus} label={`Fulfilment: ${humanize(o.fulfilmentStatus)}`} /></span>}
          actions={["paid", "partially_refunded", "refunded"].includes(o.paymentStatus) ? <a href={`/api/admin/orders/${o.id}/invoice`} className="inline-flex h-9 items-center rounded-store-sm border border-line-strong bg-surface px-3 text-[13px] font-medium hover:bg-surface-muted">Download invoice</a> : undefined}
        />
        <div className="mb-4">
          <Notice tone="info">This is the order as it was sold. Line items, prices, tax and addresses are copies taken at order time, so they do not change when the catalogue does. This screen has no way to edit them.</Notice>
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Panel title="Line items" flush>
              <TableWrap label="Order line items">
                <table className={tableClass}>
                  <thead>
                    <tr><Th>Product (as sold)</Th><Th>SKU</Th><Th align="right">Qty</Th><Th align="right">Unit price</Th><Th align="right">Tax rate</Th><Th align="right">Tax</Th><Th align="right">Line total</Th>{canLicences && <Th align="right">Licences</Th>}</tr>
                  </thead>
                  <tbody>
                    {o.items.map((i) => (
                      <tr key={i.id} className={trClass}>
                        <Td>{i.productName}{i.variantLabel && <span className="text-fg-muted"> · {i.variantLabel}</span>}<div className="text-xs text-fg-muted">{i.publisherName}</div></Td>
                        <Td mono>{i.sku ?? <span className="font-sans text-fg-subtle">None</span>}</Td>
                        <Td align="right">{i.quantity}</Td>
                        <Td align="right">{formatMoney(i.unitPriceCents, o.currency)}</Td>
                        <Td align="right">{formatBps(i.taxRateBps)}</Td>
                        <Td align="right">{formatMoney(i.taxCents, o.currency)}</Td>
                        <Td align="right">{formatMoney(i.totalCents, o.currency)}</Td>
                        {canLicences && <Td align="right">{i.licences.assigned + i.licences.delivered} live{i.licences.delivered > 0 && <span className="block text-xs text-fg-muted">{i.licences.delivered} revealed</span>}{i.licences.revoked > 0 && <span className="block text-xs text-fg-muted">{i.licences.revoked} withdrawn</span>}</Td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <dl className="ml-auto grid max-w-xs gap-1 border-t border-line px-4 py-3 text-[13px]">
                <div className="flex justify-between"><dt className="text-fg-muted">Subtotal</dt><dd className="tabular-nums">{formatMoney(o.subtotalCents, o.currency)}</dd></div>
                {o.discountCents > 0 && <div className="flex justify-between"><dt className="text-fg-muted">Discount{o.couponCode && <span className="ml-1 font-mono text-[11px]">({o.couponCode})</span>}</dt><dd className="tabular-nums">−{formatMoney(o.discountCents, o.currency)}</dd></div>}
                <div className="flex justify-between"><dt className="text-fg-muted">Tax <span className="text-[11px]">({o.taxBasis})</span></dt><dd className="tabular-nums">{formatMoney(o.taxCents, o.currency)}</dd></div>
                <div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>Total</dt><dd className="tabular-nums">{formatMoney(o.totalCents, o.currency)}</dd></div>
              </dl>
            </Panel>

            <Panel title="Customer consent">
              {o.consent ? (
                <KV
                  columns={1}
                  items={[
                    { label: "Terms of Sale", value: <>{o.consent.termsVersion ?? "—"}{o.consent.termsAcceptedAt && <span className="text-fg-muted"> · accepted {formatDateTime(o.consent.termsAcceptedAt)}</span>}</> },
                    { label: "Withdrawal notice", value: <>{o.consent.withdrawalAckVersion ?? "—"}{o.consent.withdrawalAckAt && <span className="text-fg-muted"> · acknowledged {formatDateTime(o.consent.withdrawalAckAt)}</span>}</> },
                    { label: "Connection recorded", value: o.consent.ipRecorded ? "Yes (stored as a keyed hash, not an address)" : "No" },
                  ]}
                />
              ) : (
                <p className="text-sm text-fg-muted">Not recorded: this order was placed before checkout consent was captured.</p>
              )}
            </Panel>

            <Panel title="Status history" flush>
              {o.events.length === 0 ? (
                <EmptyState title="No status events" />
              ) : (
                <TableWrap label="Order status history">
                  <table className={tableClass}>
                    <thead><tr><Th>When</Th><Th>From</Th><Th>To</Th><Th>By</Th><Th>Reason</Th></tr></thead>
                    <tbody>
                      {o.events.map((e) => (
                        <tr key={`${e.createdAt.toISOString()}-${e.toStatus}`} className={trClass}>
                          <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(e.createdAt)}</Td>
                          <Td>{e.fromStatus ? <StatusBadge value={e.fromStatus} /> : "—"}</Td>
                          <Td><StatusBadge value={e.toStatus} /></Td>
                          <Td>{e.actor}</Td>
                          <Td>{e.reason ?? "—"}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Panel>

            {canPayments && (
              <Panel title="Payments" flush>
                {o.payments.length === 0 ? (
                  <EmptyState title="No payment attempts" />
                ) : (
                  <TableWrap label="Payments for this order">
                    <table className={tableClass}>
                      <thead><tr><Th>Created</Th><Th>Provider</Th><Th>Reference</Th><Th>Transaction</Th><Th align="right">Amount</Th><Th>Status</Th></tr></thead>
                      <tbody>
                        {o.payments.map((p) => (
                          <tr key={p.id} className={trClass}>
                            <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(p.createdAt)}</Td>
                            <Td>{p.provider}</Td>
                            <Td mono>{p.providerPaymentId ?? "—"}</Td>
                            <Td mono>{p.providerTransactionId ?? "—"}</Td>
                            <Td align="right">{formatMoney(p.amountCents, p.currency)}</Td>
                            <Td><StatusBadge value={p.status} />{p.failureCode && <span className="ml-1 text-xs text-fg-muted">{p.failureCode}</span>}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Panel>
            )}

            {canPayments && (
              <RefundPanel
                orderNumber={o.orderNumber}
                canRefund={can(ctx, "refunds:process")}
                payments={o.refundable.map((r) => ({ ...r, provider: o.payments.find((p) => p.id === r.paymentId)?.provider ?? "", currency: o.currency, status: o.payments.find((p) => p.id === r.paymentId)?.status ?? "" }))}
                items={o.items.map((i) => ({ id: i.id, name: i.productName, totalCents: i.totalCents, revealed: i.licences.delivered, live: i.licences.assigned + i.licences.delivered }))}
                refunds={o.refunds.map((r) => ({ ...r, currency: r.currency, createdAt: r.createdAt.toISOString(), completedAt: r.completedAt ? r.completedAt.toISOString() : null }))}
              />
            )}
          </div>

          <div className="space-y-4">
            <Panel title="Customer">
              <KV columns={1} items={[{ label: "Account", value: <Link href={`/admin/customers/${o.customer.id}`} className="text-primary hover:underline">{o.customer.email}</Link> }, { label: "Name", value: o.customer.name ?? "—" }]} />
              <p className="mt-2 text-xs text-fg-muted">The current account. The addresses below are the copies this order used.</p>
            </Panel>
            <Panel title="Billing address (as at order time)"><Address value={o.billingAddress} /></Panel>
            <Panel title="Shipping address (as at order time)"><Address value={o.shippingAddress} /></Panel>
            {(o.customerNote) && <Panel title="Customer's note"><p className="whitespace-pre-wrap break-words text-sm">{o.customerNote}</p></Panel>}
            {canManualFulfil && (
              <Panel title={`Manual fulfilment · ${orderStatusLabel(o, refundInProgress)}`}>
                <ManualFulfilmentPanel orderId={o.id} orderNumber={o.orderNumber} customerEmail={o.customer.email} state={{ note: o.fulfilmentNote, activationRequired: o.activationRequired, fulfilled: o.fulfilmentStatus === "fulfilled", fulfilledAt: o.fulfilledAt ? o.fulfilledAt.toISOString() : null, fulfilledBy: o.fulfilledBy, canStart: o.status === "paid" }} />
              </Panel>
            )}
            {awaitingReview && <Notice tone="warning">Paid and waiting for your review. No licence has been delivered. {approvable ? "Check the order, then approve it to assign the keys and email the customer." : "Someone with permission to manage licences must approve it."}</Notice>}
            {(cancellable || approvable) && <Panel title="Actions"><div className="flex flex-col items-start gap-3">{approvable && <ApproveFulfilmentControl orderId={o.id} orderNumber={o.orderNumber} lines={o.items.map((i) => ({ id: i.id, label: i.productName + (i.variantLabel ? ` (${i.variantLabel})` : ""), quantity: i.quantity, keys: (selectable.find((s) => s.orderItemId === i.id)?.keys ?? []).map((k) => ({ id: k.id, state: k.state, supplier: k.supplier, addedAt: k.addedAt.toISOString(), expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null })) }))} />}{cancellable && <OrderCancelControl id={o.id} orderNumber={o.orderNumber} />}</div></Panel>}
            <OrderEmailStages orderId={o.id} orderNumber={o.orderNumber} stages={emailStages} canSend={canManageEmails && welcomable} canRetry={canManageEmails} />
            <Panel title="Order">
              <KV columns={1} items={[{ label: "Order number", value: <Mono>{o.orderNumber}</Mono> }, { label: "Placed", value: o.placedAt ? formatDateTime(o.placedAt) : "Not placed" }, { label: "Created", value: formatDateTime(o.createdAt) }, { label: "Currency", value: o.currency }]} />
            </Panel>
          </div>
        </div>
      </>
    );
  });
}
