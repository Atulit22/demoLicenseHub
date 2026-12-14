import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AuditHistory } from "../../_lib/AuditHistory";
import { CouponForm, DeleteCoupon } from "@/components/admin/CouponForm";
import { Badge, EmptyState, KV, LinkCell, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import { couponState, describeCouponValue } from "@/lib/admin/coupon";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";
import { STORE_CURRENCY } from "@/lib/currency";

export const metadata = { title: "Discount code" };

export default function CouponPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the discount code" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("coupons:read", async (ctx) => {
    const [c, options] = await Promise.all([q.couponDetail(ctx, id), q.couponFormOptions(ctx)]);
    if (!c) notFound();
    const canManage = can(ctx, "coupons:manage");
    const st = couponState(c, ctx.now);
    return (
      <>
        <PageHead
          back={{ href: "/admin/coupons", label: "Discount codes" }}
          title={c.code}
          description={<span>{describeCouponValue(c)} · <Badge tone={st.tone}>{st.label}</Badge></span>}
          actions={canManage && c.recent.length === 0 ? <DeleteCoupon id={c.id} code={c.code} /> : undefined}
        />
        <div className="space-y-4">
          <Panel title="Use">
            <KV columns={3} items={[
              { label: "Uses (live orders)", value: c.maxRedemptions ? `${c.uses} of ${c.maxRedemptions}` : c.uses },
              { label: "Discount given", value: formatMoney(c.discountGivenCents, c.currency ?? STORE_CURRENCY) },
              { label: "Created", value: formatDateTime(c.createdAt) },
            ]} />
          </Panel>
          <Panel title="Settings">
            <CouponForm
              mode="edit"
              used={c.recent.length > 0}
              readOnly={!canManage}
              publishers={options.publishers}
              categories={options.categories}
              initial={{ id: c.id, code: c.code, description: c.description, kind: c.kind, percentBps: c.percentBps, amountCents: c.amountCents, currency: c.currency, minSubtotalCents: c.minSubtotalCents, publisherId: c.publisher?.id ?? null, categoryId: c.category?.id ?? null, startsAt: c.startsAt?.toISOString() ?? null, endsAt: c.endsAt?.toISOString() ?? null, maxRedemptions: c.maxRedemptions, maxPerCustomer: c.maxPerCustomer, firstOrderOnly: c.firstOrderOnly, active: c.active }}
            />
          </Panel>
          <Panel title="Recent orders" flush description="The 25 most recent orders that used this code, including failed and cancelled ones (those do not count as uses).">
            {c.recent.length === 0 ? (
              <EmptyState title="Not used yet" />
            ) : (
              <TableWrap label="Orders using this code">
                <table className={tableClass}>
                  <thead><tr><Th>Order</Th><Th>Customer</Th><Th align="right">Discount</Th><Th>Status</Th><Th>When</Th></tr></thead>
                  <tbody>
                    {c.recent.map((r) => (
                      <tr key={r.orderId} className={trClass}>
                        <Td><LinkCell href={`/admin/orders/${r.orderId}`}><span className="font-mono">{r.orderNumber}</span></LinkCell></Td>
                        <Td>{r.customerEmail}</Td>
                        <Td align="right" className="tabular-nums">{formatMoney(r.discountCents, r.currency)}</Td>
                        <Td><StatusBadge value={r.orderStatus} /></Td>
                        <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(r.createdAt)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Panel>
          {c.history && c.history.length > 0 && <AuditHistory rows={c.history} />}
        </div>
      </>
    );
  });
}
