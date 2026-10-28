import { Suspense } from "react";
import { EmptyState, FilterForm, LinkCell, opts, PageHead, Pager, Panel, SearchField, SelectField, SortTh, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Customers" };

export default function CustomersPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Customers" description="Registered customer accounts. Passwords, session tokens and one-time tokens are never shown here." />
      <Suspense fallback={<TableSkeleton rows={6} label="Loading customers" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("customers:read", async (ctx) => {
    const sp = await searchParams;
    const { list, filter, sort, dir } = await q.customers(ctx, sp);
    const active = Boolean(filter.q || filter.status || filter.verified !== undefined);
    const th = { base: sp, path: "/admin/customers", current: sort, dir };
    return (
      <Panel flush>
        <FilterForm action="/admin/customers" active={active}>
          <SearchField defaultValue={filter.q} placeholder="Email or name" />
          <SelectField name="status" label="Account" value={filter.status} options={opts(["active", "suspended", "deleted"])} />
          <SelectField name="verified" label="Email" value={filter.verified === undefined ? undefined : filter.verified ? "yes" : "no"} options={[{ value: "yes", label: "Verified" }, { value: "no", label: "Not verified" }]} />
        </FilterForm>
        {list.items.length === 0 ? (
          <EmptyState title={active ? "No customers match these filters" : "No customers yet"}>{active ? "Remove a filter or try a different search term." : "Customer accounts appear here when people register on the storefront."}</EmptyState>
        ) : (
          <TableWrap label="Customers">
            <table className={tableClass}>
              <caption className="sr-only">Customers, {list.total} in total</caption>
              <thead>
                <tr>
                  <SortTh label="Email" sortKey="email" {...th} />
                  <Th>Name</Th>
                  <Th>Account</Th>
                  <Th>Email verified</Th>
                  <Th align="right">Orders</Th>
                  <SortTh label="Registered" sortKey="created" {...th} />
                  <Th>Last active</Th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((c) => (
                  <tr key={c.id} className={trClass}>
                    <Td><LinkCell href={`/admin/customers/${c.id}`}>{c.email}</LinkCell></Td>
                    <Td>{c.name ?? <span className="text-fg-subtle">—</span>}</Td>
                    <Td><StatusBadge value={c.status} /></Td>
                    <Td>{c.emailVerified ? "Yes" : <span className="text-fg-muted">No</span>}</Td>
                    <Td align="right">{c.orderCount}</Td>
                    <Td className="whitespace-nowrap text-fg-muted">{formatDate(c.createdAt)}</Td>
                    <Td className="whitespace-nowrap text-fg-muted">{c.lastActiveAt ? formatDateTime(c.lastActiveAt) : "Never"}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pager path="/admin/customers" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
      </Panel>
    );
  });
}
