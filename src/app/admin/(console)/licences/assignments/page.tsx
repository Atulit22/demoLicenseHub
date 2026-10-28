import { Suspense } from "react";
import { Badge, EmptyState, LinkCell, PageHead, Pager, Panel, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../../_lib/guard";

export const metadata = { title: "Licence assignments" };

export default function AssignmentsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Licence assignments" description="Which inventory entry went to which order line, and when it was delivered or revoked. The key itself is never shown." />
      <Suspense fallback={<TableSkeleton label="Loading assignments" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("licences:read", async (ctx) => {
    const sp = await searchParams;
    const { list } = await q.assignments(ctx, sp);
    return (
      <Panel flush>
        {list.items.length === 0 ? (
          <EmptyState title="No assignments yet">A licence is assigned to an order line when the order is fulfilled. There are no orders yet.</EmptyState>
        ) : (
          <TableWrap label="Licence assignments">
            <table className={tableClass}>
              <caption className="sr-only">Licence assignments, {list.total} in total</caption>
              <thead><tr><Th>Assigned</Th><Th>Order</Th><Th>Product (as sold)</Th><Th>Inventory entry</Th><Th>Delivered</Th><Th>State</Th></tr></thead>
              <tbody>
                {list.items.map((a) => (
                  <tr key={a.id} className={trClass}>
                    <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(a.assignedAt)}</Td>
                    <Td><LinkCell href={`/admin/orders/${a.order.id}`}>{a.order.orderNumber}</LinkCell></Td>
                    <Td>{a.productName}</Td>
                    <Td mono>{a.inventoryId.slice(0, 10)}…</Td>
                    <Td className="whitespace-nowrap text-fg-muted">{a.deliveredAt ? formatDateTime(a.deliveredAt) : "Not delivered"}</Td>
                    <Td>{a.revokedAt ? <Badge tone="danger">Revoked</Badge> : a.deliveredAt ? <Badge tone="success">Delivered</Badge> : <Badge tone="info">Assigned</Badge>}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pager path="/admin/licences/assignments" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
      </Panel>
    );
  });
}
