import { Suspense } from "react";
import { AdminUserControls } from "@/components/admin/AccountForms";
import { Badge, EmptyState, Notice, PageHead, Pager, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Admin users" };

export default function AdminUsersPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Admin users" description="Staff who can sign in to this application. Accounts are created by an operator with database access (npm run admin:create), never through the website." />
      <Suspense fallback={<TableSkeleton rows={4} label="Loading administrators" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("admins:read", async (ctx) => {
    const sp = await searchParams;
    const { list } = await q.adminUsers(ctx, sp);
    const canManage = can(ctx, "admins:manage");
    return (
      <div className="space-y-4">
        {canManage && <Notice tone="info">You can change the role or status of other administrators, not your own. Either change ends that person’s sessions, and is recorded in the audit log. The last active super administrator cannot be demoted or disabled.</Notice>}
        <Panel flush>
          {list.items.length === 0 ? (
            <EmptyState title="No administrators">Create one with npm run admin:create.</EmptyState>
          ) : (
            <TableWrap label="Administrators">
              <table className={tableClass}>
                <caption className="sr-only">Administrators, {list.total} in total</caption>
                <thead><tr><Th>Administrator</Th><Th>Role</Th><Th>Status</Th><Th>Created</Th><Th>Last active</Th>{canManage && <Th>Actions</Th>}</tr></thead>
                <tbody>
                  {list.items.map((a) => (
                    <tr key={a.id} className={trClass}>
                      <Td>{a.name}<div className="text-xs text-fg-muted">{a.email}</div>{a.id === ctx.me.id && <Badge tone="info">You</Badge>}</Td>
                      <Td><StatusBadge value={a.role} label={a.role === "super_admin" ? "Super admin" : "Admin"} /></Td>
                      <Td><StatusBadge value={a.status} /></Td>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDate(a.createdAt)}</Td>
                      <Td className="whitespace-nowrap text-fg-muted">{a.lastActiveAt ? formatDateTime(a.lastActiveAt) : "Never"}</Td>
                      {canManage && <Td>{a.id === ctx.me.id ? <span className="text-xs text-fg-subtle">Not available for yourself</span> : <AdminUserControls adminId={a.id} email={a.email} role={a.role} status={a.status} />}</Td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/admin-users" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
