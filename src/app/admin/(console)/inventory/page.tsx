import Link from "next/link";
import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, PageHead, Pager, Panel, SearchField, SelectField, StatCard, Td, TableSkeleton, TableWrap, Th, tableClass, trClass, StatusBadge } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Stock levels" };

export default function InventoryPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Stock levels" description="Licence keys held per commercial product, counted in the database. Only counts are read here: no key, ciphertext or fingerprint is ever selected." />
      <Suspense fallback={<TableSkeleton label="Loading stock levels" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

const LEVEL = {
  out: <Badge tone="danger">Out of stock</Badge>,
  low: <Badge tone="warning">Low stock</Badge>,
  ok: <Badge tone="success">In stock</Badge>,
} as const;

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("licences:read", async (ctx) => {
    const sp = await searchParams;
    const { list, counts, filter, threshold } = await q.inventory(ctx, sp);
    const active = Boolean(filter.q || filter.level);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatCard label="Available" value={counts.available} />
          <StatCard label="Reserved" value={counts.reserved} />
          <StatCard label="Assigned or delivered" value={counts.assigned + counts.delivered} />
          <StatCard label="Revoked or invalid" value={counts.invalid} />
        </div>
        <Panel flush title="Commercial products" description={`Low stock means at or below the product's own threshold (set on its edit page), or ${threshold} available keys when it has none. Sold = assigned or delivered to an order; Disabled = revoked or invalid.`}>
          <FilterForm action="/admin/inventory" active={active}>
            <SearchField defaultValue={filter.q} placeholder="Name or SKU" />
            <SelectField name="level" label="Stock level" value={filter.level} options={[{ value: "out", label: "Out of stock" }, { value: "low", label: "Low stock" }, { value: "ok", label: "In stock" }]} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={active ? "No products match these filters" : "No commercial products yet"}>
              {active ? "Remove a filter." : "Reference products carry no stock. Create or promote a commercial product to track keys for it."}
            </EmptyState>
          ) : (
            <TableWrap label="Stock by product">
              <table className={tableClass}>
                <caption className="sr-only">Stock levels, {list.total} products</caption>
                <thead><tr><Th>Product</Th><Th>SKU</Th><Th>Status</Th><Th align="right">Total</Th><Th align="right">Available</Th><Th align="right">Reserved</Th><Th align="right">Sold</Th><Th align="right">Disabled</Th><Th align="right">Threshold</Th><Th>Level</Th><Th><span className="sr-only">Keys</span></Th></tr></thead>
                <tbody>
                  {list.items.map((r) => (
                    <tr key={r.variantId} className={trClass}>
                      <Td><LinkCell href={`/admin/products/${r.variantId}`}>{r.name}{r.variantLabel ? ` (${r.variantLabel})` : ""}</LinkCell></Td>
                      <Td mono>{r.sku ?? <span className="text-fg-subtle">—</span>}</Td>
                      <Td><StatusBadge value={r.status} /></Td>
                      <Td align="right">{r.total}</Td>
                      <Td align="right">{r.available}</Td>
                      <Td align="right">{r.reserved}</Td>
                      <Td align="right">{r.assigned}</Td>
                      <Td align="right">{r.disabled}</Td>
                      <Td align="right">{r.threshold}</Td>
                      <Td>{LEVEL[r.level]}</Td>
                      <Td>{r.total > 0 ? <Link href={`/admin/licences?product=${r.variantId}`} className="text-primary hover:underline">View keys</Link> : null}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/inventory" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
