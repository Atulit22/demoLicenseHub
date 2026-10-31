import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, LinkCell, PageHead, Pager, Panel, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../../_lib/guard";

export const metadata = { title: "Import batches" };

export default function BatchesPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead back={{ href: "/admin/licences", label: "Licence inventory" }} title="Import batches" description="Every bulk key import: who imported it, when, from which file and purchase reference, and what the keys cost. This is the evidence for supplier claims and for profitability. A batch never holds a key." />
      <Suspense fallback={<TableSkeleton label="Loading import batches" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("licences:read", async (ctx) => {
    const sp = await searchParams;
    const { list } = await q.licenceBatches(ctx, sp);
    return (
      <div className="space-y-4">
        {can(ctx, "licences:manage") && (
          <p><Link href="/admin/licences/import" className="inline-flex h-9 items-center rounded-store-sm bg-action px-4 text-[13px] font-semibold text-on-action hover:bg-action-hover">Import keys</Link></p>
        )}
        <Panel flush>
          {list.items.length === 0 ? (
            <EmptyState title="No imports recorded yet">Keys imported from now on are grouped into batches here. Keys stocked before batches were recorded have no batch.</EmptyState>
          ) : (
            <TableWrap label="Import batches">
              <table className={tableClass}>
                <caption className="sr-only">Import batches, {list.total} in total</caption>
                <thead><tr><Th>Imported</Th><Th>By</Th><Th>Purchase reference</Th><Th>File</Th><Th align="right">File rows</Th><Th align="right">Imported</Th><Th align="right">Duplicate</Th><Th align="right">Invalid</Th><Th align="right">Still available</Th><Th align="right">Cost per key</Th></tr></thead>
                <tbody>
                  {list.items.map((b) => (
                    <tr key={b.id} className={trClass}>
                      <Td className="whitespace-nowrap"><LinkCell href={`/admin/licences/batches/${b.id}`}>{formatDateTime(b.createdAt)}</LinkCell></Td>
                      <Td className="text-fg-muted">{b.importedByEmail}</Td>
                      <Td>{b.purchaseReference ?? <span className="text-fg-subtle">—</span>}</Td>
                      <Td className="text-fg-muted">{b.sourceName ?? "—"}</Td>
                      <Td align="right">{b.rowsTotal ?? <span className="text-fg-subtle">—</span>}</Td>
                      <Td align="right">{b.keyCount}</Td>
                      <Td align="right">{b.rowsDuplicate ?? <span className="text-fg-subtle">—</span>}</Td>
                      <Td align="right">{b.rowsInvalid ?? <span className="text-fg-subtle">—</span>}</Td>
                      <Td align="right">{b.available}</Td>
                      <Td align="right">{b.acquisitionCostCents !== null && b.currency ? formatMoney(b.acquisitionCostCents, b.currency) : <span className="text-fg-subtle">—</span>}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/licences/batches" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
