import Link from "next/link";
import { Suspense } from "react";
import { Badge, EmptyState, FilterForm, LinkCell, opts, PageHead, Pager, Panel, SearchField, SelectField, SortTh, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, humanize } from "@/lib/admin/format";
import { can, getAdminPageContext } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Suppliers" };

export default function SuppliersPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Suppliers" /><TableSkeleton rows={4} label="Loading suppliers" /></>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const ctx0 = await getAdminPageContext();
  const canCreate = ctx0 ? can(ctx0, "supplier:write") : false;
  return (
    <>
      <PageHead
        title="Suppliers"
        description="Where licences come from. A supplier authorises resale only while it is active and has a confirmed written agreement on file."
        actions={canCreate ? <Link href="/admin/suppliers/new" className="inline-flex h-9 items-center rounded-store-sm bg-action px-3 text-[13px] font-semibold text-on-action hover:bg-action-hover">New supplier</Link> : undefined}
      />
      {await guard("supplier:read", async (ctx) => {
        const sp = await searchParams;
        const { list, filter, sort, dir } = await q.suppliers(ctx, sp);
        const active = Boolean(filter.q || filter.type || filter.active !== undefined);
        const th = { base: sp, path: "/admin/suppliers", current: sort, dir };
        return (
          <Panel flush>
            <FilterForm action="/admin/suppliers" active={active}>
              <SearchField defaultValue={filter.q} placeholder="Name or slug" />
              <SelectField name="type" label="Type" value={filter.type} options={opts(["publisher", "distributor", "supplier", "internal"])} />
              <SelectField name="active" label="Status" value={filter.active === undefined ? undefined : String(filter.active)} options={[{ value: "true", label: "Active" }, { value: "false", label: "Inactive" }]} />
            </FilterForm>
            {list.items.length === 0 ? (
              <EmptyState
                title={active ? "No suppliers match these filters" : "No suppliers configured"}
                action={!active && canCreate ? <Link href="/admin/suppliers/new" className="text-[13px] text-primary hover:underline">Add a supplier</Link> : undefined}
              >
                {active ? "Remove a filter or try a different search term." : "Connect an authorized supplier before importing commercial inventory."}
              </EmptyState>
            ) : (
              <TableWrap label="Suppliers">
                <table className={tableClass}>
                  <caption className="sr-only">Suppliers, {list.total} in total</caption>
                  <thead>
                    <tr>
                      <SortTh label="Supplier" sortKey="name" {...th} />
                      <Th>Type</Th>
                      <Th>Status</Th>
                      <Th>Agreement</Th>
                      <Th align="right">Supplier products</Th>
                      <Th align="right">Mapped</Th>
                      <Th align="right">Unmapped</Th>
                      <SortTh label="Updated" sortKey="updated" {...th} />
                    </tr>
                  </thead>
                  <tbody>
                    {list.items.map((s) => (
                      <tr key={s.id} className={trClass}>
                        <Td><LinkCell href={`/admin/suppliers/${s.id}`}>{s.name}</LinkCell><div className="font-mono text-xs text-fg-muted">{s.slug}</div></Td>
                        <Td>{humanize(s.type)}</Td>
                        <Td><Badge tone={s.active ? "success" : "neutral"}>{s.active ? "Active" : "Inactive"}</Badge></Td>
                        <Td><Badge tone={s.agreementConfirmed ? "success" : "warning"}>{s.agreementConfirmed ? "Confirmed" : "Not confirmed"}</Badge></Td>
                        <Td align="right">{s.mappings.total}</Td>
                        <Td align="right">{s.mappings.mapped}</Td>
                        <Td align="right">{s.mappings.unmapped}</Td>
                        <Td className="whitespace-nowrap text-fg-muted">{formatDate(s.updatedAt)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
            <Pager path="/admin/suppliers" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
          </Panel>
        );
      })}
    </>
  );
}
