import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SelectField, Td, TableSkeleton, TableWrap, Th, tableClass, trClass, type Tone } from "@/components/admin/ui";
import { formatDateTime, humanize } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Support" };

const TICKET_TONE: Record<string, Tone> = { open: "warning", answered: "info", closed: "neutral" };
const STATUS_LABEL: Record<string, string> = { open: "Waiting for us", answered: "Waiting for customer", closed: "Closed" };

export default function SupportPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Support" /><TableSkeleton rows={8} label="Loading support requests" /></>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Support" description="Customer requests and refund requests. Replies are emailed to the customer; internal notes are never shown to them." />
      {await guard("support:read", async (ctx) => {
        const sp = await searchParams;
        const { list, filter } = await q.supportTickets(ctx, sp);
        const active = Boolean(filter.q || filter.status || filter.category || filter.refund);
        return (
          <Panel flush>
            <FilterForm action="/admin/support" active={active}>
              <SearchField defaultValue={filter.q} placeholder="Number, subject, email or order" />
              <SelectField name="status" label="Status" value={filter.status} options={[{ value: "open", label: "Waiting for us" }, { value: "answered", label: "Waiting for customer" }, { value: "closed", label: "Closed" }]} />
              <SelectField name="category" label="Topic" value={filter.category} options={["order", "licence_key", "refund", "billing", "account", "other"].map((v) => ({ value: v, label: humanize(v) }))} />
              <SelectField name="refund" label="Refund" value={filter.refund} options={[{ value: "pending", label: "Refund request pending" }]} any="Any" />
            </FilterForm>
            {list.items.length === 0 ? (
              <EmptyState title={active ? "No requests match" : "No support requests yet"}>{active ? "Try different filters." : "Customers open requests from their account."}</EmptyState>
            ) : (
              <TableWrap label="Support requests">
                <table className={tableClass}>
                  <caption className="sr-only">Support requests, {list.total} in total</caption>
                  <thead><tr><Th>Request</Th><Th>Customer</Th><Th>Order</Th><Th>Topic</Th><Th>Status</Th><Th>Last activity</Th></tr></thead>
                  <tbody>
                    {list.items.map((t) => (
                      <tr key={t.id} className={trClass}>
                        <Td><LinkCell href={`/admin/support/${t.id}`}>{t.subject}</LinkCell><div className="font-mono text-xs text-fg-muted">{t.number} · {t.messageCount} message{t.messageCount === 1 ? "" : "s"}</div></Td>
                        <Td><LinkCell href={`/admin/customers/${t.customer.id}`}>{t.customer.email}</LinkCell></Td>
                        <Td>{t.order ? <LinkCell href={`/admin/orders/${t.order.id}`}><span className="font-mono">{t.order.orderNumber}</span></LinkCell> : <span className="text-fg-subtle">—</span>}</Td>
                        <Td>{humanize(t.category)}{t.refundRequest && <div><Badge tone={t.refundRequest.status === "pending" ? "warning" : "neutral"}>Refund {t.refundRequest.status}</Badge></div>}</Td>
                        <Td><Badge tone={TICKET_TONE[t.status]}>{STATUS_LABEL[t.status] ?? t.status}</Badge></Td>
                        <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(t.lastActivityAt)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
            <Pager path="/admin/support" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
          </Panel>
        );
      })}
    </>
  );
}
