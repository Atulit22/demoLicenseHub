import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, Notice, opts, PageHead, Pager, Panel, SearchField, SelectField, SortTh, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatBps, formatDate, formatMoney, humanize } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";
import { STORE_CURRENCY } from "@/lib/currency";

export const metadata = { title: "Pricing" };

export default function PricingPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Pricing" description="Tresbizz’s selling price, the publisher’s reference price and the supplier’s cost, side by side and never mixed. Amounts are whole cents; this list shows the default currency. Edit a price on the product’s page." />
      <Suspense fallback={<TableSkeleton label="Loading prices" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("pricing:read", async (ctx) => {
    const sp = await searchParams;
    const { list, options, filter, sort, dir } = await q.pricing(ctx, sp);
    const active = Object.values(filter).some(Boolean);
    const th = { base: sp, path: "/admin/pricing", current: sort, dir };
    return (
      <div className="space-y-4">
        <Notice tone="info">VAT is not applied here. Whether an amount includes VAT is recorded as published; the tax rules, supplied by Tresbizz, decide the tax at checkout.</Notice>
        <Panel flush>
          <FilterForm action="/admin/pricing" active={active}>
            <SearchField defaultValue={filter.q} placeholder="Name, SKU, publisher" />
            <SelectField name="publisher" label="Publisher" value={filter.publisherId} options={options.publishers.map((p) => ({ value: p.id, label: p.name }))} />
            <SelectField name="origin" label="Origin" value={filter.origin} options={opts(["reference", "commercial"])} />
            <SelectField name="price" label="Pricing" value={filter.priceState} options={[{ value: "priced", label: "Priced" }, { value: "reference-only", label: "Reference price only" }, { value: "unpriced", label: "Unpriced" }]} />
            <SelectField name="status" label="Status" value={filter.status} options={opts(["draft", "pending_review", "active", "inactive", "discontinued"])} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={active ? "No products match these filters" : "No products"}>{active ? "Remove a filter or try a different search term." : "There is nothing to price yet."}</EmptyState>
          ) : (
            <TableWrap label="Prices">
              <table className={tableClass}>
                <caption className="sr-only">Prices, {list.total} products</caption>
                <thead>
                  <tr>
                    <SortTh label="Product" sortKey="name" {...th} />
                    <SortTh label="SKU" sortKey="sku" {...th} />
                    <Th align="right">Supplier cost</Th>
                    <Th align="right">Selling price</Th>
                    <Th align="right">Publisher ref. price</Th>
                    <Th align="right">Margin</Th>
                    <Th>Currency</Th>
                    <Th>VAT</Th>
                    <Th>Effective</Th>
                    <Th>Source</Th>
                    <SortTh label="Status" sortKey="status" {...th} />
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((r) => (
                    <tr key={r.id} className={trClass}>
                      <Td>
                        <LinkCell href={`/admin/products/${r.id}#pricing`}>{r.name}</LinkCell>
                        {r.variantLabel && <span className="text-fg-muted"> · {r.variantLabel}</span>}
                        <div className="text-xs text-fg-muted">{r.publisherName}</div>
                      </Td>
                      <Td mono>{r.sku ?? <span className="font-sans text-fg-subtle">None</span>}</Td>
                      <Td align="right">{r.supplierCost ? <span title={`From ${r.supplierCost.supplierName}`}>{formatMoney(r.supplierCost.costCents, r.supplierCost.currency)}</span> : <span className="text-fg-subtle">None</span>}</Td>
                      <Td align="right">{r.price?.sellingPriceCents != null ? formatMoney(r.price.sellingPriceCents, r.price.currency) : <span className="text-fg-subtle">None</span>}</Td>
                      <Td align="right">{r.price?.referencePriceCents != null ? formatMoney(r.price.referencePriceCents, r.price.currency) : <span className="text-fg-subtle">None</span>}</Td>
                      <Td align="right">{r.margin ? <span title={`${formatMoney(r.margin.marginCents, r.price?.currency ?? STORE_CURRENCY)}`}>{formatBps(r.margin.marginBps)}</span> : <span className="text-fg-subtle" title="Needs a tax-exclusive Tresbizz selling price and a supplier cost in the same currency">n/a</span>}</Td>
                      <Td mono>{r.price?.currency ?? "—"}</Td>
                      <Td>{r.price ? (r.price.taxInclusive ? "Incl. VAT" : "Excl. VAT") : "—"}<div className="text-xs text-fg-muted">{humanize(r.taxClass)} class</div></Td>
                      <Td className="whitespace-nowrap text-fg-muted">{r.priceValidFrom ? formatDate(r.priceValidFrom) : "—"}</Td>
                      <Td>{r.priceSource === "licensehub" ? <Badge tone="info">Tresbizz</Badge> : r.priceSource === "publisher_reference" ? <Badge>Publisher reference</Badge> : <span className="text-fg-subtle">—</span>}</Td>
                      <Td><StatusBadge value={r.status} /></Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/pricing" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
