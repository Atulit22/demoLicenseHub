import { Suspense } from "react";
import { DateField, EmptyState, FilterForm, Notice, PageHead, Pager, Panel, SearchField, SelectField, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { AuditMetadata } from "../_lib/AuditMetadata";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Audit log" };

export default function AuditPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Audit log" description="Who changed what, newest first. Records are added with the change they describe and can never be edited or deleted through this application." />
      <Suspense fallback={<TableSkeleton label="Loading the audit log" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

const single = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("audit:read", async (ctx) => {
    const sp = await searchParams;
    const { list, options, filter } = await q.auditLog(ctx, sp);
    const active = Boolean(filter.adminId || filter.action || filter.entityType || filter.entityId || filter.from || filter.to);
    const groups = [...new Set(options.actions.map((a) => `${a.split(".")[0]}.`))];
    return (
      <div className="space-y-4">
        <Notice tone="info">Passwords, session tokens, API secrets and licence keys are never written to this log. Changes show the fields that changed, before and after.</Notice>
        <Panel flush>
          <FilterForm action="/admin/audit" active={active}>
            <SelectField name="admin" label="Administrator" value={filter.adminId} options={options.admins.map((a) => ({ value: a.id, label: a.email }))} />
            <SelectField name="action" label="Action" value={filter.action} options={[...groups.map((g) => ({ value: g, label: `${g}* (all)` })), ...options.actions.map((a) => ({ value: a, label: a }))]} />
            <SelectField name="entity" label="Entity" value={filter.entityType} options={options.entityTypes.map((e) => ({ value: e, label: e }))} />
            <SearchField name="entityId" label="Entity id" defaultValue={single(sp.entityId)} placeholder="Exact id" />
            <DateField name="from" label="From" value={single(sp.from)} />
            <DateField name="to" label="To" value={single(sp.to)} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={active ? "No records match these filters" : "No administrative activity yet"}>{active ? "Remove a filter or widen the date range." : "Records appear here when an administrator changes something."}</EmptyState>
          ) : (
            <TableWrap label="Audit log">
              <table className={tableClass}>
                <caption className="sr-only">Audit log, {list.total} records</caption>
                <thead><tr><Th>When</Th><Th>Administrator</Th><Th>Action</Th><Th>Entity</Th><Th>Change</Th><Th>Request</Th></tr></thead>
                <tbody>
                  {list.items.map((a) => (
                    <tr key={a.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(a.createdAt)}</Td>
                      <Td>{a.adminEmail}</Td>
                      <Td className="font-medium">{a.action}</Td>
                      <Td>{a.entityType}{a.entityId && <div className="font-mono text-[11px] text-fg-muted">{a.entityId}</div>}</Td>
                      <Td className="min-w-64"><AuditMetadata value={a.metadata} /></Td>
                      <Td mono>{a.correlationId ? a.correlationId.slice(0, 8) : "—"}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/audit" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
