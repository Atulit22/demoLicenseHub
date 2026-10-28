import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SortTh, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import { can, getAdminPageContext } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Categories" };

export default function CategoriesPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Categories" /><TableSkeleton rows={6} label="Loading categories" /></>}>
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
        title="Categories"
        description="The top level of the catalogue hierarchy. A category holds subcategories and product families; one that is still in use cannot be deleted."
        actions={canCreate ? <Link href="/admin/categories/new" className="inline-flex h-9 items-center rounded-store-sm bg-action px-3 text-[13px] font-semibold text-on-action hover:bg-action-hover">New category</Link> : undefined}
      />
      {await guard("catalogue:read", async (ctx) => {
        const sp = await searchParams;
        const { list, filter, sort, dir } = await q.categories(ctx, sp);
        const th = { base: sp, path: "/admin/categories", current: sort, dir };
        return (
          <Panel flush>
            <FilterForm action="/admin/categories" active={Boolean(filter.q)}>
              <SearchField defaultValue={filter.q} placeholder="Name or slug" />
            </FilterForm>
            {list.items.length === 0 ? (
              <EmptyState title={filter.q ? "No categories match" : "No categories"}>{filter.q ? "Try a different search term." : "Categories are created with the catalogue, or here."}</EmptyState>
            ) : (
              <TableWrap label="Categories">
                <table className={tableClass}>
                  <caption className="sr-only">Categories, {list.total} in total</caption>
                  <thead>
                    <tr>
                      <SortTh label="Category" sortKey="name" {...th} />
                      <Th align="right">Subcategories</Th>
                      <Th align="right">Families</Th>
                      <Th align="right">Products</Th>
                      <SortTh label="Updated" sortKey="updated" {...th} />
                    </tr>
                  </thead>
                  <tbody>
                    {list.items.map((c) => (
                      <tr key={c.id} className={trClass}>
                        <Td><LinkCell href={`/admin/categories/${c.id}`}>{c.name}</LinkCell><div className="font-mono text-xs text-fg-muted">{c.slug}</div></Td>
                        <Td align="right">{c.subcategoryCount}</Td>
                        <Td align="right">{c.familyCount}</Td>
                        <Td align="right"><Link href={`/admin/products?category=${c.id}`} className="hover:underline">{c.productCount}</Link></Td>
                        <Td className="whitespace-nowrap text-fg-muted">{formatDate(c.updatedAt)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
            <Pager path="/admin/categories" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
          </Panel>
        );
      })}
    </>
  );
}
