import Link from "next/link";
import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, Notice, opts, PageHead, Pager, Panel, SearchField, SelectField, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime, formatMoney } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { can } from "@/server/admin/pageAuth";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Licence inventory" };

export default function LicencesPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Licence inventory" description="The keys LicenseHub holds for sale. Keys are encrypted and are never shown or returned by this application. Stock is added by an audited bulk import (or, later, a supplier feed); keys are assigned to orders only by the fulfilment process." />
      <Suspense fallback={<TableSkeleton label="Loading licence inventory" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("licences:read", async (ctx) => {
    const sp = await searchParams;
    const { list, stock, counts, filter } = await q.licences(ctx, sp);
    const active = Boolean(filter.q || filter.batchId || filter.status || filter.variantId || filter.supplierId);
    return (
      <div className="space-y-4">
        {can(ctx, "licences:manage") && (
          <p><Link href="/admin/licences/import" className="inline-flex h-9 items-center rounded-store-sm bg-action px-4 text-[13px] font-semibold text-on-action hover:bg-action-hover">Import keys</Link></p>
        )}
        {counts.total === 0 && !active ? (
          <Panel flush>
            <EmptyState title="No licence inventory">Import keys a supplier has supplied to start stocking products.</EmptyState>
          </Panel>
        ) : (
          <>
            <Panel title="Stock by status" description="Counts across the whole inventory.">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-5">
                {[["Available", counts.available], ["Reserved", counts.reserved], ["Assigned", counts.assigned], ["Delivered", counts.delivered], ["Invalid or revoked", counts.invalid]].map(([label, n]) => (
                  <div key={label as string}><dt className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">{label}</dt><dd className="mt-0.5 text-lg font-semibold tabular-nums">{n}</dd></div>
                ))}
              </dl>
            </Panel>

            <Panel title="Products with inventory" flush description={stock.total > stock.items.length ? `${stock.items.length} of ${stock.total} products shown.` : undefined}>
              <TableWrap label="Stock by product">
                <table className={tableClass}>
                  <thead><tr><Th>Product</Th><Th align="right">Available</Th><Th align="right">Reserved</Th><Th align="right">Assigned</Th><Th align="right">Total</Th><Th>Level</Th></tr></thead>
                  <tbody>
                    {stock.items.map((s) => (
                      <tr key={s.variantId} className={trClass}>
                        <Td><LinkCell href={`/admin/products/${s.variantId}`}>{s.name}</LinkCell></Td>
                        <Td align="right">{s.available}</Td>
                        <Td align="right">{s.reserved}</Td>
                        <Td align="right">{s.assigned}</Td>
                        <Td align="right">{s.total}</Td>
                        <Td>{s.available === 0 ? <Badge tone="danger">Shortage</Badge> : <Badge tone="success">In stock</Badge>}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Panel>

            <Panel flush title="Inventory entries">
              <FilterForm action="/admin/licences" active={active} keep={{ product: filter.variantId, supplier: filter.supplierId, batch: filter.batchId }}>
                <SearchField defaultValue={filter.q} placeholder="Product name or SKU" />
                <SelectField name="status" label="Status" value={filter.status} options={opts(["available", "reserved", "assigned", "delivered", "revoked", "invalid"])} />
              </FilterForm>
              {list.items.length === 0 ? (
                <EmptyState title="No entries match these filters">Remove a filter.</EmptyState>
              ) : (
                <TableWrap label="Licence inventory entries">
                  <table className={tableClass}>
                    <caption className="sr-only">Licence inventory, {list.total} entries</caption>
                    <thead><tr><Th>Entry</Th><Th>Product</Th><Th>Supplier</Th><Th>Status</Th><Th>Key</Th><Th>Reserved until</Th><Th align="right">Acquisition cost</Th><Th>Added</Th></tr></thead>
                    <tbody>
                      {list.items.map((l) => (
                        <tr key={l.id} className={trClass}>
                          <Td mono><Link href={`/admin/licences/${l.id}`} className="hover:underline">{l.id.slice(0, 10)}…</Link></Td>
                          <Td><Link href={`/admin/products/${l.variant.id}`} className="hover:underline">{l.variant.name}</Link></Td>
                          <Td>{l.supplier ? <Link href={`/admin/suppliers/${l.supplier.id}`} className="hover:underline">{l.supplier.name}</Link> : <span className="text-fg-subtle">Internal</span>}</Td>
                          <Td><StatusBadge value={l.status} /></Td>
                          <Td><span className="font-mono text-xs text-fg-muted" title="Keys are encrypted and are never displayed in the admin">••••••••</span></Td>
                          <Td className="whitespace-nowrap text-fg-muted">{l.reservedUntil ? formatDateTime(l.reservedUntil) : "—"}</Td>
                          <Td align="right">{l.acquisitionCostCents !== null && l.currency ? formatMoney(l.acquisitionCostCents, l.currency) : <span className="text-fg-subtle">—</span>}</Td>
                          <Td className="whitespace-nowrap text-fg-muted">{formatDate(l.createdAt)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
              <Pager path="/admin/licences" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
            </Panel>
          </>
        )}
        <Notice tone="info">There is deliberately no “assign a key” action here: assignment happens only inside the fulfilment transaction, which locks the key and the order together. Keys are never displayed.</Notice>
      </div>
    );
  });
}
