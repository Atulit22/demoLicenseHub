import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SelectField, SortTh, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Product families" };

export default function FamiliesPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Product families" description="A family is the software as a customer thinks of it (for example Microsoft 365). Its variants are the separately purchasable editions. Variants are never flattened into unrelated products." />
      <Suspense fallback={<TableSkeleton label="Loading product families" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("catalogue:read", async (ctx) => {
    const sp = await searchParams;
    const { list, options, filter, sort, dir } = await q.families(ctx, sp);
    const active = Boolean(filter.q || filter.publisherId || filter.categoryId);
    const th = { base: sp, path: "/admin/families", current: sort, dir };
    return (
      <Panel flush>
        <FilterForm action="/admin/families" active={active}>
          <SearchField defaultValue={filter.q} placeholder="Family id, product or publisher" />
          <SelectField name="publisher" label="Publisher" value={filter.publisherId} options={options.publishers.map((p) => ({ value: p.id, label: p.name }))} />
          <SelectField name="category" label="Category" value={filter.categoryId} options={options.categories.map((c) => ({ value: c.id, label: c.name }))} />
        </FilterForm>
        {list.items.length === 0 ? (
          <EmptyState title={active ? "No families match these filters" : "No product families"}>{active ? "Remove a filter or try a different search term." : "Families are created with the catalogue (npm run db:seed or a catalogue import)."}</EmptyState>
        ) : (
          <TableWrap label="Product families">
            <table className={tableClass}>
              <caption className="sr-only">Product families, {list.total} in total</caption>
              <thead>
                <tr>
                  <SortTh label="Family" sortKey="name" {...th} />
                  <Th>Variants</Th>
                  <SortTh label="Publisher" sortKey="publisher" {...th} />
                  <Th>Category</Th>
                  <SortTh label="Updated" sortKey="updated" {...th} />
                </tr>
              </thead>
              <tbody>
                {list.items.map((f) => (
                  <tr key={f.id} className={trClass}>
                    <Td><LinkCell href={`/admin/families/${f.id}`}>{f.sampleNames[0] ?? f.catalogueFamilyId}</LinkCell><div className="font-mono text-xs text-fg-muted">{f.catalogueFamilyId}</div></Td>
                    <Td><span className="tabular-nums">{f.variantCount}</span>{f.variantCount > 1 && <span className="text-fg-muted"> · {f.sampleNames.slice(0, 2).join(", ")}{f.variantCount > 2 ? "…" : ""}</span>}</Td>
                    <Td><Link href={`/admin/publishers/${f.publisher.id}`} className="hover:underline">{f.publisher.name}</Link></Td>
                    <Td>{f.category.name}{f.subcategory && <span className="text-fg-muted"> › {f.subcategory.name}</span>}</Td>
                    <Td className="whitespace-nowrap text-fg-muted">{formatDate(f.updatedAt)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pager path="/admin/families" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
      </Panel>
    );
  });
}
