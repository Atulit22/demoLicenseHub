import Link from "next/link";
import { Suspense } from "react";
import { AUTHORISATION_TEXT, Badge, EmptyState, FilterForm, LinkCell, opts, PageHead, Pager, Panel, SearchField, SelectField, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import { can, getAdminPageContext } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Supplier mappings" };

export default function MappingsPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Supplier mappings" /><TableSkeleton rows={5} label="Loading supplier mappings" /></>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const ctx0 = await getAdminPageContext();
  const canMap = ctx0 ? can(ctx0, "supplier:map") : false;
  return (
    <>
      <PageHead
        title="Supplier mappings"
        description="Each supplier SKU, and the LicenseHub product it is mapped to. A product is authorised for resale only through a mapped supplier that is active and has a confirmed agreement; this screen cannot override that."
        actions={canMap ? <Link href="/admin/supplier-mappings/new" className="inline-flex h-9 items-center rounded-store-sm bg-action px-3 text-[13px] font-semibold text-on-action hover:bg-action-hover">New mapping</Link> : undefined}
      />
      {await guard("supplier:read", async (ctx) => {
        const sp = await searchParams;
        const { list, suppliers, filter } = await q.mappings(ctx, sp);
        const active = Boolean(filter.q || filter.supplierId || filter.mappingStatus);
        return (
          <Panel flush>
            <FilterForm action="/admin/supplier-mappings" active={active}>
              <SearchField defaultValue={filter.q} placeholder="Supplier SKU or product" />
              <SelectField name="supplier" label="Supplier" value={filter.supplierId} options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
              <SelectField name="status" label="Mapping" value={filter.mappingStatus} options={opts(["unmapped", "mapped", "rejected"])} />
            </FilterForm>
            {list.items.length === 0 ? (
              <EmptyState title={active ? "No mappings match these filters" : "No supplier products"}>
                {active ? "Remove a filter or try a different search term." : suppliers.length === 0 ? "No suppliers configured. Connect an authorized supplier before importing commercial inventory." : "No supplier SKU has been imported or mapped yet."}
              </EmptyState>
            ) : (
              <TableWrap label="Supplier mappings">
                <table className={tableClass}>
                  <caption className="sr-only">Supplier mappings, {list.total} in total</caption>
                  <thead>
                    <tr><Th>Supplier</Th><Th>Supplier SKU</Th><Th>LicenseHub product</Th><Th>Mapping</Th><Th>Authorisation</Th><Th>Supplier availability</Th><Th align="right">Cost</Th><Th>Last observed</Th></tr>
                  </thead>
                  <tbody>
                    {list.items.map((m) => (
                      <tr key={m.id} className={trClass}>
                        <Td><Link href={`/admin/suppliers/${m.supplier.id}`} className="hover:underline">{m.supplier.name}</Link></Td>
                        <Td><LinkCell href={`/admin/supplier-mappings/${m.id}`}>{m.supplierSku}</LinkCell>{m.supplierName && <div className="text-xs text-fg-muted">{m.supplierName}</div>}</Td>
                        <Td>{m.variant ? <Link href={`/admin/products/${m.variant.id}`} className="hover:underline">{m.variant.name}</Link> : <span className="text-fg-subtle">Not mapped</span>}</Td>
                        <Td><StatusBadge value={m.mappingStatus} /></Td>
                        <Td><Badge tone={m.authorisation === "authorised" ? "success" : "neutral"}>{AUTHORISATION_TEXT[m.authorisation]}</Badge></Td>
                        <Td>{m.availability ? <><StatusBadge value={m.availability.status} />{m.availability.quantity !== null && <span className="ml-1 text-xs text-fg-muted">{m.availability.quantity}</span>}</> : <span className="text-fg-subtle">Not reported</span>}</Td>
                        <Td align="right">{m.cost ? formatMoney(m.cost.costCents, m.cost.currency) : <span className="text-fg-subtle">None</span>}</Td>
                        <Td className="whitespace-nowrap text-fg-muted">{m.availability ? formatDateTime(m.availability.observedAt) : "—"}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
            <Pager path="/admin/supplier-mappings" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
          </Panel>
        );
      })}
    </>
  );
}
