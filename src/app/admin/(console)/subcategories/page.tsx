import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SelectField, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Subcategories" };

export default function SubcategoriesPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Subcategories" description="Every subcategory across all categories. They are created, renamed and removed on their category’s page." />
      <Suspense fallback={<TableSkeleton rows={6} label="Loading subcategories" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("catalogue:read", async (ctx) => {
    const sp = await searchParams;
    const { list, options, filter } = await q.subcategories(ctx, sp);
    const active = Boolean(filter.q || filter.categoryId);
    return (
      <Panel flush>
        <FilterForm action="/admin/subcategories" active={active}>
          <SearchField defaultValue={filter.q} placeholder="Name or slug" />
          <SelectField name="category" label="Category" value={filter.categoryId} options={options.categories.map((c) => ({ value: c.id, label: c.name }))} />
        </FilterForm>
        {list.items.length === 0 ? (
          <EmptyState title={active ? "No subcategories match" : "No subcategories"}>{active ? "Remove a filter or try a different search term." : "Add subcategories on a category’s page."}</EmptyState>
        ) : (
          <TableWrap label="Subcategories">
            <table className={tableClass}>
              <caption className="sr-only">Subcategories, {list.total} in total</caption>
              <thead>
                <tr><Th>Subcategory</Th><Th>Category</Th><Th align="right">Families</Th><Th align="right">Products</Th></tr>
              </thead>
              <tbody>
                {list.items.map((s) => (
                  <tr key={s.id} className={trClass}>
                    <Td>{s.name}<div className="font-mono text-xs text-fg-muted">{s.slug}</div></Td>
                    <Td><LinkCell href={`/admin/categories/${s.categoryId}`}>{s.categoryName}</LinkCell></Td>
                    <Td align="right">{s.familyCount}</Td>
                    <Td align="right"><Link href={`/admin/products?subcategory=${s.id}`} className="hover:underline">{s.productCount}</Link></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pager path="/admin/subcategories" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
      </Panel>
    );
  });
}
