import Link from "next/link";
import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SelectField, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatMoney } from "@/lib/admin/format";
import { couponState, describeCouponValue } from "@/lib/admin/coupon";
import { can, getAdminPageContext } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";
import { STORE_CURRENCY } from "@/lib/currency";

export const metadata = { title: "Discount codes" };

const STATES = [
  { value: "active", label: "Active now" },
  { value: "scheduled", label: "Scheduled" },
  { value: "expired", label: "Expired" },
  { value: "inactive", label: "Deactivated" },
];

export default function CouponsPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Discount codes" /><TableSkeleton rows={6} label="Loading discount codes" /></>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const ctx0 = await getAdminPageContext();
  const canManage = ctx0 ? can(ctx0, "coupons:manage") : false;
  return (
    <>
      <PageHead
        title="Discount codes"
        description="Codes customers enter at checkout. A discount comes off before tax and never takes an order to zero. Uses are counted only for orders that are not failed or cancelled."
        actions={canManage ? <Link href="/admin/coupons/new" className="inline-flex h-9 items-center rounded-store-sm bg-action px-3 text-[13px] font-semibold text-on-action hover:bg-action-hover">New discount code</Link> : undefined}
      />
      {await guard("coupons:read", async (ctx) => {
        const sp = await searchParams;
        const { list, filter } = await q.coupons(ctx, sp);
        const active = Boolean(filter.q || filter.state);
        return (
          <Panel flush>
            <FilterForm action="/admin/coupons" active={active}>
              <SearchField defaultValue={filter.q} placeholder="Code or description" />
              <SelectField name="state" label="State" value={filter.state} options={STATES} />
            </FilterForm>
            {list.items.length === 0 ? (
              <EmptyState title={active ? "No discount codes match" : "No discount codes yet"}>{active ? "Try a different search or state." : canManage ? "Create one with “New discount code”." : "A super administrator can create them."}</EmptyState>
            ) : (
              <TableWrap label="Discount codes">
                <table className={tableClass}>
                  <caption className="sr-only">Discount codes, {list.total} in total</caption>
                  <thead>
                    <tr><Th>Code</Th><Th>Discount</Th><Th>Applies to</Th><Th>Valid</Th><Th align="right">Uses</Th><Th align="right">Given</Th><Th>State</Th></tr>
                  </thead>
                  <tbody>
                    {list.items.map((c) => {
                      const st = couponState(c, ctx.now);
                      return (
                        <tr key={c.id} className={trClass}>
                          <Td><LinkCell href={`/admin/coupons/${c.id}`}><span className="font-mono">{c.code}</span></LinkCell>{c.description && <div className="text-xs text-fg-muted">{c.description}</div>}</Td>
                          <Td>{describeCouponValue(c)}{c.minSubtotalCents ? <div className="text-xs text-fg-muted">min. {formatMoney(c.minSubtotalCents, c.currency ?? STORE_CURRENCY)}</div> : null}</Td>
                          <Td className="text-fg-muted">{[c.publisher?.name, c.category?.name].filter(Boolean).join(" · ") || "Everything"}{c.firstOrderOnly && <div className="text-xs">First order only</div>}</Td>
                          <Td className="whitespace-nowrap text-fg-muted">{c.startsAt ? formatDate(c.startsAt) : "Now"} – {c.endsAt ? formatDate(c.endsAt) : "no end"}</Td>
                          <Td align="right">{c.uses}{c.maxRedemptions ? <span className="text-fg-muted"> / {c.maxRedemptions}</span> : null}</Td>
                          <Td align="right" className="tabular-nums">{c.discountGivenCents ? formatMoney(c.discountGivenCents, c.currency ?? STORE_CURRENCY) : "—"}</Td>
                          <Td><Badge tone={st.tone}>{st.label}</Badge></Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            )}
            <Pager path="/admin/coupons" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
          </Panel>
        );
      })}
    </>
  );
}
