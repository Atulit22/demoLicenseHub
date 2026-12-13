import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LicenceDisableControl, LicenceExpiryControl } from "@/components/admin/LicenceControls";
import { KV, NotStated, Notice, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { AuditHistory } from "../../_lib/AuditHistory";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Licence key" };

export default function LicenceKeyPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the licence key" />}>
      <Content params={params} />
    </Suspense>
  );
}

const TRAIL_TEXT: Record<string, string> = {
  licence_reserved: "Reserved for an order",
  licence_assigned: "Sold (assigned to the order)",
  licence_delivered: "Delivered (shown to the customer)",
  reservation_released: "Reservation released",
};

const NEXT_STEP: Record<string, string> = {
  available: "Untouched stock. It can be sold, or disabled here.",
  reserved: "Held for an order in progress. It cannot be disabled until the order is fulfilled or the reservation lapses.",
  assigned: "Assigned to an order. It is with a customer, so withdrawing it needs a replacement or refund process that does not exist yet.",
  delivered: "Delivered to a customer. Withdrawing it needs a replacement or refund process that does not exist yet.",
  revoked: "Withdrawn after sale. This is final.",
  invalid: "Taken out of circulation. This is final; it can never be reserved or sold.",
};

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("licences:read", async (ctx) => {
    const data = await q.licenceDetail(ctx, id);
    if (!data) notFound();
    const { licence: l, history, trail } = data;
    const productName = l.variant.variantLabel ? `${l.variant.name} (${l.variant.variantLabel})` : l.variant.name;
    return (
      <>
        <PageHead back={{ href: "/admin/licences", label: "Licence inventory" }} title={`Licence key ${l.id.slice(0, 10)}…`} description={<span className="flex items-center gap-1.5"><StatusBadge value={l.status} />{productName}</span>} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Panel title="Record">
              <KV
                columns={3}
                items={[
                  { label: "Entry id", value: <span className="font-mono text-xs">{l.id}</span> },
                  { label: "Product", value: <Link href={`/admin/products/${l.variant.id}`} className="hover:underline">{productName}</Link> },
                  { label: "SKU", value: l.variant.sku ?? <NotStated /> },
                  { label: "Region", value: l.region ?? l.variant.region ?? <NotStated /> },
                  { label: "Status", value: <StatusBadge value={l.status} /> },
                  { label: "Key", value: <span className="font-mono text-xs text-fg-muted" title="Keys are encrypted and are never displayed in the admin">••••••••</span> },
                  { label: "Supplier-confirmed expiry", value: l.expiresAt ? <span>{formatDateTime(l.expiresAt)} UTC{l.expiresAt.getTime() <= ctx.now.getTime() && <> · <strong className="text-danger">expired</strong></>}<span className="block text-xs text-fg-muted">Confirmed by: {l.expiryRef}</span></span> : <NotStated /> },
                  { label: "Stocked", value: formatDateTime(l.createdAt) },
                  { label: "Last changed", value: formatDateTime(l.updatedAt) },
                  { label: "Entered via", value: l.source ?? <NotStated /> },
                  { label: "Import batch", value: l.batch ? <Link href={`/admin/licences/batches/${l.batch.id}`} className="hover:underline">{l.batch.purchaseReference ?? formatDateTime(l.batch.createdAt)}</Link> : <span className="text-fg-subtle">Stocked before batches were recorded</span> },
                  { label: "Supplier", value: l.supplier ? (can(ctx, "supplier:read") ? <Link href={`/admin/suppliers/${l.supplier.id}`} className="hover:underline">{l.supplier.name}</Link> : l.supplier.name) : <span className="text-fg-subtle">Internal</span> },
                  { label: "Supplier SKU", value: l.supplierSku ?? <NotStated /> },
                  { label: "Acquisition cost", value: l.acquisitionCostCents !== null && l.currency ? formatMoney(l.acquisitionCostCents, l.currency) : <NotStated /> },
                ]}
              />
            </Panel>

            <Panel title="Reservation and assignment" description="Where this key is in the order lifecycle.">
              <KV
                columns={3}
                items={[
                  { label: "Reserved until", value: l.reservedUntil ? formatDateTime(l.reservedUntil) : "—" },
                  { label: "Order", value: l.order ? (can(ctx, "orders:read") ? <Link href={`/admin/orders/${l.order.id}`} className="font-mono text-xs hover:underline">{l.order.orderNumber}</Link> : <span className="font-mono text-xs">{l.order.orderNumber}</span>) : "—" },
                  { label: "Assigned", value: l.assignment ? formatDateTime(l.assignment.assignedAt) : "—" },
                  { label: "Delivered", value: l.assignment?.deliveredAt ? formatDateTime(l.assignment.deliveredAt) : "—" },
                  { label: "Revoked", value: l.assignment?.revokedAt ? formatDateTime(l.assignment.revokedAt) : "—" },
                ]}
              />
            </Panel>

            {trail.length > 0 && (
              <Panel title="Order history" description="Each time this key was reserved, sold, delivered or given back." flush>
                <TableWrap label="Order history of this key">
                  <table className={tableClass}>
                    <caption className="sr-only">Order history of this key</caption>
                    <thead><tr><Th>When</Th><Th>What</Th><Th>By</Th><Th>Order</Th></tr></thead>
                    <tbody>
                      {trail.map((e, i) => (
                        <tr key={i} className={trClass}>
                          <Td className="whitespace-nowrap">{formatDateTime(e.at)}</Td>
                          <Td>{TRAIL_TEXT[e.type] ?? e.type}</Td>
                          <Td className="font-mono text-xs text-fg-muted">{e.actor}</Td>
                          <Td>{can(ctx, "orders:read") ? <Link href={`/admin/orders/${e.orderId}`} className="text-primary hover:underline">View order</Link> : "—"}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              </Panel>
            )}

            {history && history.length > 0 && <AuditHistory rows={history} />}
          </div>

          <div className="space-y-4">
            <Panel title="Lifecycle">
              <p className="text-[13px] text-fg-muted">{NEXT_STEP[l.status]}</p>
              {l.status === "available" && can(ctx, "licences:manage") && (
                <div className="mt-3"><LicenceDisableControl id={l.id} product={productName} /></div>
              )}
              {can(ctx, "licences:manage") && (
                <div className="mt-3"><LicenceExpiryControl id={l.id} current={l.expiresAt ? l.expiresAt.toISOString() : null} currentRef={l.expiryRef} /></div>
              )}
            </Panel>
            <Notice tone="info">There is no way to view a key from the admin. Delivery to a customer happens only through their own, audited, rate-limited reveal.</Notice>
          </div>
        </div>
      </>
    );
  });
}
