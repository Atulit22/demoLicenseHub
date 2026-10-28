import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SortTh, Td, TableSkeleton, TableWrap, tableClass, trClass } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import { can, getAdminPageContext } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Publishers" };

export default function PublishersPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Publishers" /><TableSkeleton rows={6} label="Loading publishers" /></>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const ctx0 = await getAdminPageContext();
  const canCreate = ctx0 ? can(ctx0, "catalogue:write") : false;
  return (
    <>
      <PageHead
        title="Publishers"
        description="The software companies whose products the catalogue lists. Listing a publisher does not mean LicenseHub is an authorised reseller of its products."
        actions={canCreate ? <Link href="/admin/publishers/new" className="inline-flex h-9 items-center rounded-store-sm bg-action px-3 text-[13px] font-semibold text-on-action hover:bg-action-hover">New publisher</Link> : undefined}
      />
      {await guard("catalogue:read", async (ctx) => {
        const sp = await searchParams;
        const { list, filter, sort, dir } = await q.publishers(ctx, sp);
        const th = { base: sp, path: "/admin/publishers", current: sort, dir };
        return (
          <Panel flush>
            <FilterForm action="/admin/publishers" active={Boolean(filter.q)}>
              <SearchField defaultValue={filter.q} placeholder="Name or slug" />
            </FilterForm>
            {list.items.length === 0 ? (
              <EmptyState title={filter.q ? "No publishers match" : "No publishers"}>{filter.q ? "Try a different search term." : "Publishers are created with the catalogue, or here."}</EmptyState>
            ) : (
              <TableWrap label="Publishers">
                <table className={tableClass}>
                  <caption className="sr-only">Publishers, {list.total} in total</caption>
                  <thead>
                    <tr>
                      <SortTh label="Publisher" sortKey="name" {...th} />
                      <SortTh label="Product families" sortKey="families" {...th} align="right" />
                      <th scope="col" className="whitespace-nowrap border-b border-line bg-surface-muted px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-fg-muted">Products</th>
                      <SortTh label="Updated" sortKey="updated" {...th} />
                    </tr>
                  </thead>
                  <tbody>
                    {list.items.map((p) => (
                      <tr key={p.id} className={trClass}>
                        <Td><LinkCell href={`/admin/publishers/${p.id}`}>{p.name}</LinkCell><div className="font-mono text-xs text-fg-muted">{p.slug}</div></Td>
                        <Td align="right">{p.familyCount}</Td>
                        <Td align="right"><Link href={`/admin/products?publisher=${p.id}`} className="hover:underline">{p.productCount}</Link></Td>
                        <Td className="whitespace-nowrap text-fg-muted">{formatDate(p.updatedAt)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
            <Pager path="/admin/publishers" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
          </Panel>
        );
      })}
    </>
  );
}
