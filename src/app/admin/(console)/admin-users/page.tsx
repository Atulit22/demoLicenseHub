import { Suspense } from "react";
import { AdminUserControls } from "@/components/admin/AccountForms";
import { InviteAdmin, ResetMfaControl, RevokeInvite } from "@/components/admin/AdminInvites";
import { Badge, EmptyState, Notice, PageHead, Pager, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Admin users" };

export default function AdminUsersPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Admin users" description="Staff who can sign in to this application. A super administrator adds people by invitation; there is no public registration." />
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
    const invites = (await q.invitations(ctx, {})).list;
    return (
      <div className="space-y-4">
        {canManage && <Notice tone="info">You can change the role or status of other administrators, not your own. Either change ends that person’s sessions, and is recorded in the audit log. The last active super administrator cannot be demoted or disabled.</Notice>}
        <Panel flush>
          {list.items.length === 0 ? (
            <EmptyState title="No administrators">Create the first one with npm run admin:create, then invite the rest here.</EmptyState>
          ) : (
            <TableWrap label="Administrators">
              <table className={tableClass}>
                <caption className="sr-only">Administrators, {list.total} in total</caption>
                <thead><tr><Th>Administrator</Th><Th>Role</Th><Th>Status</Th><Th>Two-step</Th><Th>Created</Th><Th>Last active</Th>{canManage && <Th>Actions</Th>}</tr></thead>
                <tbody>
                  {list.items.map((a) => (
                    <tr key={a.id} className={trClass}>
                      <Td>{a.name}<div className="text-xs text-fg-muted">{a.email}</div>{a.id === ctx.me.id && <Badge tone="info">You</Badge>}</Td>
                      <Td><StatusBadge value={a.role} label={a.role === "super_admin" ? "Super admin" : "Admin"} /></Td>
                      <Td><StatusBadge value={a.status} /></Td>
                      <Td>{a.mfaEnabled ? <Badge tone="success">On</Badge> : <Badge tone="warning">Off</Badge>}</Td>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDate(a.createdAt)}</Td>
                      <Td className="whitespace-nowrap text-fg-muted">{a.lastActiveAt ? formatDateTime(a.lastActiveAt) : "Never"}</Td>
                      {canManage && <Td>{a.id === ctx.me.id ? <span className="text-xs text-fg-subtle">Not available for yourself</span> : <div className="flex flex-col items-start gap-2"><AdminUserControls adminId={a.id} email={a.email} role={a.role} status={a.status} />{a.mfaEnabled && <ResetMfaControl adminId={a.id} email={a.email} />}</div>}</Td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/admin-users" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
        {canManage && (
          <Panel title="Invite an administrator" description="They choose their own password from a one-time link. You choose the role.">
            <InviteAdmin />
          </Panel>
        )}
        <Panel flush title="Invitations" description="Pending links work once and expire after 3 days.">
          {invites.items.length === 0 ? (
            <EmptyState title="No invitations yet" />
          ) : (
            <TableWrap label="Invitations">
              <table className={tableClass}>
                <caption className="sr-only">Invitations, {invites.total} in total</caption>
                <thead><tr><Th>Invitee</Th><Th>Role</Th><Th>State</Th><Th>Invited by</Th><Th>Expires</Th>{canManage && <Th>Actions</Th>}</tr></thead>
                <tbody>
                  {invites.items.map((i) => (
                    <tr key={i.id} className={trClass}>
                      <Td>{i.name}<div className="text-xs text-fg-muted">{i.email}</div></Td>
                      <Td><StatusBadge value={i.role} label={i.role === "super_admin" ? "Super admin" : "Admin"} /></Td>
                      <Td><StatusBadge value={i.state} /></Td>
                      <Td className="text-fg-muted">{i.invitedByEmail}</Td>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(i.expiresAt)}</Td>
                      {canManage && <Td>{i.state === "pending" ? <RevokeInvite id={i.id} email={i.email} /> : null}</Td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Panel>
      </div>
    );
  });
}
