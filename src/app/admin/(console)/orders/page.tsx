import Link from "next/link";
import { Suspense } from "react";
import { orderStatusLabel } from "@/lib/admin/format";
import { EmptyState, FilterForm, LinkCell, opts, PageHead, Pager, Panel, SearchField, SelectField, SortTh, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Orders" };

const ORDER = ["pending", "payment_pending", "paid", "processing", "fulfilled", "completed", "cancelled", "refunded", "partially_refunded", "failed"];
const PAYMENT = ["unpaid", "pending", "authorized", "paid", "failed", "refunded", "partially_refunded"];
const FULFILMENT = ["unfulfilled", "processing", "fulfilled", "failed"];

export default function OrdersPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Orders" description={<>Real orders only, as they were sold: items, prices and payment are read-only here. Open an order to record its manual fulfilment. <Link href="/admin/orders?payment=paid&fulfilment=unfulfilled" className="font-medium text-primary hover:underline">Show orders awaiting manual fulfilment</Link></>} />
      <Suspense fallback={<TableSkeleton label="Loading orders" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("orders:read", async (ctx) => {
    const sp = await searchParams;
    const { list, filter, sort, dir } = await q.orders(ctx, sp);
    const active = Boolean(filter.q || filter.status || filter.paymentStatus || filter.fulfilmentStatus || filter.customerId);
    const th = { base: sp, path: "/admin/orders", current: sort, dir };
    return (
      <Panel flush>
        <FilterForm action="/admin/orders" active={active} keep={{ customer: filter.customerId }}>
          <SearchField defaultValue={filter.q} placeholder="Order number or customer email" />
          <SelectField name="status" label="Order status" value={filter.status as string | undefined} options={opts(ORDER)} />
          <SelectField name="payment" label="Payment" value={filter.paymentStatus as string | undefined} options={opts(PAYMENT)} />
          <SelectField name="fulfilment" label="Fulfilment" value={filter.fulfilmentStatus as string | undefined} options={opts(FULFILMENT)} />
        </FilterForm>
        {list.items.length === 0 ? (
          <EmptyState title={active ? "No orders match these filters" : "No orders yet"}>{active ? "Remove a filter or try a different search term." : "Orders will appear here once commerce is enabled and customers complete checkout."}</EmptyState>
        ) : (
          <TableWrap label="Orders">
            <table className={tableClass}>
              <caption className="sr-only">Orders, {list.total} in total</caption>
              <thead>
                <tr>
                  <Th>Order</Th>
                  <Th>Customer</Th>
                  <SortTh label="Placed" sortKey="created" {...th} />
                  <Th>Status</Th>
                  <Th align="right">Subtotal</Th>
                  <Th align="right">Tax</Th>
                  <SortTh label="Total" sortKey="total" {...th} align="right" />
                  <Th>Payment</Th>
                  <Th>Fulfilment</Th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((o) => (
                  <tr key={o.id} className={trClass}>
                    <Td><LinkCell href={`/admin/orders/${o.id}`}>{o.orderNumber}</LinkCell><div className="text-xs text-fg-muted">{o.itemCount} {o.itemCount === 1 ? "line" : "lines"}</div></Td>
                    <Td><Link href={`/admin/customers/${o.customer.id}`} className="hover:underline">{o.customer.email}</Link></Td>
                    <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(o.createdAt)}</Td>
                    <Td><StatusBadge value={o.status} label={orderStatusLabel(o)} /></Td>
                    <Td align="right">{formatMoney(o.subtotalCents, o.currency)}</Td>
                    <Td align="right">{formatMoney(o.taxCents, o.currency)}</Td>
                    <Td align="right"><strong>{formatMoney(o.totalCents, o.currency)}</strong></Td>
                    <Td><StatusBadge value={o.paymentStatus} /></Td>
                    <Td><StatusBadge value={o.fulfilmentStatus} /></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pager path="/admin/orders" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
      </Panel>
    );
  });
}
