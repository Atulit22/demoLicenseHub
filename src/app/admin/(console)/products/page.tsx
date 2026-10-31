import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, opts, PageHead, Pager, Panel, Readiness, SearchField, SelectField, SortTh, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Products" };

export default function ProductsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Products" description="Every purchasable item in the commerce database. Reference products are publisher information only: they carry no price, stock or resale authorisation and cannot be ordered." />
      <Suspense fallback={<TableSkeleton label="Loading products" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("catalogue:read", async (ctx) => {
    const sp = await searchParams;
    const { list, options, filter, sort, dir } = await q.products(ctx, sp);
    const active = Object.values(filter).some(Boolean);
    const th = { base: sp, path: "/admin/products", current: sort, dir };
    return (
      <>
      {can(ctx, "catalogue:write") && <p className="mb-3"><Link href="/admin/products/new" className="inline-flex h-9 items-center rounded-store-sm bg-action px-4 text-[13px] font-semibold text-on-action hover:bg-action-hover">New product</Link> <Link href="/admin/products/import" className="ml-2 inline-flex h-9 items-center rounded-store-sm border border-line-strong bg-surface px-4 text-[13px] font-medium text-fg hover:bg-surface-muted">Import products</Link></p>}
      <Panel flush>
        <FilterForm action="/admin/products" active={active}>
          <SearchField defaultValue={filter.q} placeholder="Name, SKU, slug, publisher" />
          <SelectField name="publisher" label="Publisher" value={filter.publisherId} options={options.publishers.map((p) => ({ value: p.id, label: p.name }))} />
          <SelectField name="category" label="Category" value={filter.categoryId} options={options.categories.map((c) => ({ value: c.id, label: c.name }))} />
          <SelectField name="subcategory" label="Subcategory" value={filter.subcategoryId} options={options.subcategories.filter((s) => !filter.categoryId || s.categoryId === filter.categoryId).map((s) => ({ value: s.id, label: s.name }))} />
          <SelectField name="status" label="Status" value={filter.status} options={opts(["draft", "pending_review", "active", "inactive", "discontinued"])} />
          <SelectField name="origin" label="Origin" value={filter.origin} options={opts(["reference", "commercial"])} />
          <SelectField name="price" label="Pricing" value={filter.priceState} options={[{ value: "priced", label: "Priced" }, { value: "reference-only", label: "Reference price only" }, { value: "unpriced", label: "Unpriced" }]} />
          <SelectField name="availability" label="Availability" value={filter.availability} options={opts(["in_stock", "low_stock", "out_of_stock", "unavailable", "unknown"])} />
        </FilterForm>
        {list.items.length === 0 ? (
          <EmptyState title={active ? "No products match these filters" : "No products"}>{active ? "Remove a filter or try a different search term." : "The catalogue is empty. Reference products are loaded with npm run db:seed."}</EmptyState>
        ) : (
          <TableWrap label="Products">
            <table className={tableClass}>
              <caption className="sr-only">Products, {list.total} in total</caption>
              <thead>
                <tr>
                  <SortTh label="Product" sortKey="name" {...th} />
                  <SortTh label="SKU" sortKey="sku" {...th} />
                  <SortTh label="Publisher" sortKey="publisher" {...th} />
                  <Th>Family</Th>
                  <Th>Category</Th>
                  <Th>Price</Th>
                  <Th>Availability</Th>
                  <SortTh label="Status" sortKey="status" {...th} />
                  <Th>Orderability</Th>
                  <SortTh label="Updated" sortKey="updated" {...th} />
                  <Th><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((p) => (
                  <tr key={p.id} className={trClass}>
                    <Td>
                      <LinkCell href={`/admin/products/${p.id}`}>{p.name}</LinkCell>
                      {p.variantLabel && <span className="text-fg-muted"> · {p.variantLabel}</span>}
                      <div className="mt-0.5 flex items-center gap-1.5"><StatusBadge value={p.origin} /></div>
                    </Td>
                    <Td mono>{p.sku ?? <span className="font-sans text-fg-subtle">None</span>}</Td>
                    <Td><Link href={`/admin/publishers/${p.publisher.id}`} className="hover:underline">{p.publisher.name}</Link></Td>
                    <Td><Link href={`/admin/families/${p.familyId}`} className="font-mono text-xs hover:underline" title="Open the product family">{p.familyCode}</Link></Td>
                    <Td>{p.category.name}{p.subcategory && <span className="text-fg-muted"> › {p.subcategory.name}</span>}</Td>
                    <Td>
                      {p.priceState === "priced" && p.price ? formatMoney(p.price.sellingPriceCents, p.price.currency) : p.priceState === "reference-only" && p.price ? <span className="text-fg-muted" title="Publisher reference price: information only">Ref. {formatMoney(p.price.referencePriceCents, p.price.currency)}</span> : <span className="text-fg-subtle">Unpriced</span>}
                    </Td>
                    <Td><StatusBadge value={p.availability} /></Td>
                    <Td><StatusBadge value={p.status} /></Td>
                    <Td><Readiness value={p.readiness} /></Td>
                    <Td className="whitespace-nowrap text-fg-muted">{formatDate(p.updatedAt)}</Td>
                    <Td><Link href={`/admin/products/${p.id}`} className="text-xs text-primary hover:underline">Open<span className="sr-only"> {p.name}</span></Link></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pager path="/admin/products" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
      </Panel>
      </>
    );
  });
}
