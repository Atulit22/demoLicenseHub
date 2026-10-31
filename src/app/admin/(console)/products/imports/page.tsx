import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, LinkCell, PageHead, Pager, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../../_lib/guard";

export const metadata = { title: "Product import history" };

export default function ImportsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead back={{ href: "/admin/products", label: "Products" }} title="Product import history" description="Every bulk product import: who ran it, when, from which file, and what it created. The file itself is never kept." />
      <Suspense fallback={<TableSkeleton label="Loading import history" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("catalogue:read", async (ctx) => {
    const sp = await searchParams;
    const { list } = await q.productImports(ctx, sp);
    return (
      <div className="space-y-4">
        {can(ctx, "catalogue:write") && <p><Link href="/admin/products/import" className="inline-flex h-9 items-center rounded-store-sm bg-action px-4 text-[13px] font-semibold text-on-action hover:bg-action-hover">Import products</Link></p>}
        <Panel flush>
          {list.items.length === 0 ? (
            <EmptyState title="No imports yet">Products created from a file appear here.</EmptyState>
          ) : (
            <TableWrap label="Product imports">
              <table className={tableClass}>
                <caption className="sr-only">Product imports, {list.total} in total</caption>
                <thead><tr><Th>Imported</Th><Th>By</Th><Th>File</Th><Th>Format</Th><Th align="right">Rows</Th><Th align="right">Created</Th><Th align="right">Skipped</Th><Th>Status</Th></tr></thead>
                <tbody>
                  {list.items.map((i) => (
                    <tr key={i.id} className={trClass}>
                      <Td className="whitespace-nowrap"><LinkCell href={`/admin/products/imports/${i.id}`}>{formatDateTime(i.createdAt)}</LinkCell></Td>
                      <Td className="text-fg-muted">{i.importedByEmail}</Td>
                      <Td>{i.sourceName ?? <span className="text-fg-subtle">—</span>}</Td>
                      <Td className="uppercase text-fg-muted">{i.format}</Td>
                      <Td align="right">{i.rowCount}</Td>
                      <Td align="right">{i.createdCount}</Td>
                      <Td align="right">{i.rejectedCount}</Td>
                      <Td><StatusBadge value={i.status} /></Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/products/imports" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
