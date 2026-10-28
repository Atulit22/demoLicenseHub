import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, Notice, opts, PageHead, Pager, Panel, SearchField, SelectField, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Payments" };

export default function PaymentsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Payments" description="Read-only. A payment's state is whatever the payment provider has reported; nothing here can mark a payment as paid, refund it or change its amount." />
      <Suspense fallback={<TableSkeleton label="Loading payments" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("payments:read", async (ctx) => {
    const sp = await searchParams;
    const { list, webhooks, filter } = await q.payments(ctx, sp);
    const active = Boolean(filter.q || filter.status);
    return (
      <div className="space-y-4">
        <Notice tone="info">No payment provider is connected. Payments and webhook deliveries will appear here only once a provider is connected and commerce is enabled.</Notice>
        <Panel flush>
          <FilterForm action="/admin/payments" active={active}>
            <SearchField defaultValue={filter.q} placeholder="Payment id, provider reference or order" />
            <SelectField name="status" label="Status" value={filter.status as string | undefined} options={opts(["unpaid", "pending", "authorized", "paid", "failed", "refunded", "partially_refunded"])} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={active ? "No payments match these filters" : "No payments yet"}>{active ? "Remove a filter or try a different search term." : "Payments will appear here once commerce is enabled and a customer pays for an order."}</EmptyState>
          ) : (
            <TableWrap label="Payments">
              <table className={tableClass}>
                <caption className="sr-only">Payments, {list.total} in total</caption>
                <thead>
                  <tr><Th>Created</Th><Th>Payment</Th><Th>Order</Th><Th>Provider</Th><Th>Provider reference</Th><Th align="right">Amount</Th><Th>Status</Th></tr>
                </thead>
                <tbody>
                  {list.items.map((p) => (
                    <tr key={p.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(p.createdAt)}</Td>
                      <Td mono>{p.id}</Td>
                      <Td><LinkCell href={`/admin/orders/${p.order.id}`}>{p.order.orderNumber}</LinkCell></Td>
                      <Td>{p.provider}</Td>
                      <Td mono>{p.providerPaymentId ?? "—"}</Td>
                      <Td align="right">{formatMoney(p.amountCents, p.currency)}</Td>
                      <Td><StatusBadge value={p.status} />{p.failureCode && <span className="ml-1 text-xs text-fg-muted">{p.failureCode}</span>}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/payments" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>

        <Panel title="Webhook deliveries" flush description="Provider notifications the system has received, newest first.">
          {webhooks.length === 0 ? (
            <EmptyState title="No webhook deliveries">None have been received.</EmptyState>
          ) : (
            <TableWrap label="Webhook deliveries">
              <table className={tableClass}>
                <thead><tr><Th>Received</Th><Th>Provider</Th><Th>Event</Th><Th>State</Th></tr></thead>
                <tbody>
                  {webhooks.map((w) => (
                    <tr key={w.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(w.receivedAt)}</Td>
                      <Td>{w.provider}</Td>
                      <Td mono>{w.eventId}</Td>
                      <Td>{w.processedAt ? <Badge tone="success">Processed {formatDateTime(w.processedAt)}</Badge> : <Badge tone="warning">Not processed</Badge>}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Panel>
      </div>
    );
  });
}
