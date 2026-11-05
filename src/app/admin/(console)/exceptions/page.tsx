import { Suspense } from "react";
import { ExceptionResolveControl } from "@/components/admin/ExceptionResolve";
import { EmptyState, FilterForm, LinkCell, Notice, opts, PageHead, Pager, Panel, SelectField, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Exceptions" };

export default function ExceptionsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Exceptions" description="Problems that need a person: money taken for an order that no longer exists, a paid order whose licence could not be assigned, a payment the provider never settled. Each is raised by the system and stays open until someone resolves it." />
      <Suspense fallback={<TableSkeleton label="Loading exceptions" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("orders:read", async (ctx) => {
    const sp = await searchParams;
    const { list } = await q.exceptions(ctx, sp);
    const status = typeof sp.status === "string" ? sp.status : undefined;
    const canResolve = can(ctx, "orders:manage");
    return (
      <div className="space-y-4">
        <Notice tone="info">The system closes some of these by itself when the cause fixes itself (for example a retried fulfilment succeeds). Anything else stays here until an administrator resolves it with a note.</Notice>
        <Panel flush>
          <FilterForm action="/admin/exceptions" active={Boolean(status)}>
            <SelectField name="status" label="Status" value={status} options={opts(["open", "resolved"])} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={status ? "Nothing matches" : "No exceptions"}>{status ? "Remove the filter to see everything." : "Nothing needs attention right now."}</EmptyState>
          ) : (
            <TableWrap label="Exceptions">
              <table className={tableClass}>
                <caption className="sr-only">Exceptions, {list.total} in total</caption>
                <thead><tr><Th>Raised</Th><Th>Severity</Th><Th>Problem</Th><Th>Order</Th><Th>Status</Th>{canResolve && <Th>Action</Th>}</tr></thead>
                <tbody>
                  {list.items.map((e) => (
                    <tr key={e.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(e.createdAt)}</Td>
                      <Td><StatusBadge value={e.severity} /></Td>
                      <Td className="min-w-64">{e.summary}<div className="text-xs text-fg-muted">{e.type}</div>{e.resolutionNote && <div className="text-xs text-fg-muted">Resolved by {e.resolvedBy}: {e.resolutionNote}</div>}</Td>
                      <Td>{e.orderId ? <LinkCell href={`/admin/orders/${e.orderId}`}>{e.orderId.slice(0, 8)}</LinkCell> : "—"}</Td>
                      <Td><StatusBadge value={e.status} /></Td>
                      {canResolve && <Td>{e.status === "open" ? <ExceptionResolveControl id={e.id} summary={e.summary} /> : "—"}</Td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/exceptions" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
