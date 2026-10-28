import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, Notice, opts, PageHead, Pager, Panel, Readiness, SearchField, SelectField, SortTh, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Availability" };

export default function AvailabilityPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Availability" description="LicenseHub’s own availability for each product. What a supplier reports is separate (see supplier mappings) and never changes this on its own." />
      <Suspense fallback={<TableSkeleton label="Loading availability" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("catalogue:read", async (ctx) => {
    const sp = await searchParams;
    const { list, options, filter, sort, dir } = await q.availability(ctx, sp);
    const active = Object.values(filter).some(Boolean);
    const th = { base: sp, path: "/admin/availability", current: sort, dir };
    return (
      <div className="space-y-4">
        <Notice tone="info">“In stock” and “low stock” can only be set for a commercial product covered by a mapped, active supplier with a confirmed agreement. Marking something unavailable is always allowed.</Notice>
        <Panel flush>
          <FilterForm action="/admin/availability" active={active}>
            <SearchField defaultValue={filter.q} placeholder="Name, SKU, publisher" />
            <SelectField name="availability" label="Availability" value={filter.availability} options={opts(["in_stock", "low_stock", "out_of_stock", "unavailable", "unknown"])} />
            <SelectField name="origin" label="Origin" value={filter.origin} options={opts(["reference", "commercial"])} />
            <SelectField name="publisher" label="Publisher" value={filter.publisherId} options={options.publishers.map((p) => ({ value: p.id, label: p.name }))} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={active ? "No products match these filters" : "No products"}>{active ? "Remove a filter or try a different search term." : "There are no products yet."}</EmptyState>
          ) : (
            <TableWrap label="Availability">
              <table className={tableClass}>
                <caption className="sr-only">Availability, {list.total} products</caption>
                <thead>
                  <tr>
                    <SortTh label="Product" sortKey="name" {...th} />
                    <SortTh label="Publisher" sortKey="publisher" {...th} />
                    <Th>Availability</Th>
                    <Th align="right">Tracked stock</Th>
                    <Th>Resale authorised</Th>
                    <SortTh label="Status" sortKey="status" {...th} />
                    <Th>Orderability</Th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((p) => (
                    <tr key={p.id} className={trClass}>
                      <Td><LinkCell href={`/admin/products/${p.id}#availability`}>{p.name}</LinkCell>{p.variantLabel && <span className="text-fg-muted"> · {p.variantLabel}</span>}</Td>
                      <Td>{p.publisher.name}</Td>
                      <Td><StatusBadge value={p.availability} /></Td>
                      <Td align="right">{p.stockQuantity ?? <span className="text-fg-subtle">Not tracked</span>}</Td>
                      <Td>{p.resaleAuthorised ? "Yes" : <span className="text-fg-muted">No</span>}</Td>
                      <Td><StatusBadge value={p.status} /></Td>
                      <Td><Readiness value={p.readiness} /></Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/availability" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
