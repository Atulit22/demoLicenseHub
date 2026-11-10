import { Suspense } from "react";
import { EmailRetryControl, ExceptionResolveControl } from "@/components/admin/ExceptionResolve";
import { ProviderCaseReleaseControl } from "@/components/admin/ProviderCaseRelease";
import { describeConfig } from "@/server/admin/config";
import { EmptyState, FilterForm, LinkCell, Notice, opts, PageHead, Pager, Panel, SelectField, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Exceptions" };

/** The outbox id of a dead-letter email exception (raised by jobs/sendEmails.ts), read defensively from its detail. */
function deadEmailId(e: { type: string; detail: unknown }): string | null {
  if (e.type !== "email_dead" || !e.detail || typeof e.detail !== "object") return null;
  const id = (e.detail as Record<string, unknown>).outboxId;
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

export default function ExceptionsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Exceptions" description="Problems that need a person: money taken for an order that no longer exists, a paid order whose licence could not be assigned, a payment the provider never settled. Each is raised by the system and stays open until someone resolves it." />
      <Suspense fallback={<TableSkeleton label="Loading exceptions" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("orders:read", async (ctx) => {
    const sp = await searchParams;
    const { list } = await q.exceptions(ctx, sp);
    const status = typeof sp.status === "string" ? sp.status : undefined;
    const canResolve = can(ctx, "orders:manage");
    const canSeeCases = can(ctx, "payments:read");
    const canRelease = can(ctx, "refunds:process");
    const cases = canSeeCases ? (await q.providerCases(ctx, { status: "open" })).list : null;
    const alerts = describeConfig(ctx.env, null).operatorAlerts;
    return (
      <div className="space-y-4">
        {cases && (
          <Panel flush>
            <div className="space-y-2 p-4">
              <h2 className="text-sm font-semibold text-fg">Provider cases: refunds and disputes LicenseHub did not make</h2>
              <p className="text-[13px] text-fg-muted">Stripe reports these and LicenseHub cannot reconcile them. Nothing here changes an order, a licence or the refund ledger. While a case holds a payment, LicenseHub refuses to create or send refunds for it. Releasing the hold is your decision, with a reason, and is audited.</p>
              {alerts.recipients !== "configured" && (
                <Notice tone="warning">{alerts.recipients === "invalid" ? "OPS_ALERT_EMAIL contains an entry that is not an email address; that entry is ignored." : "No operator email address is configured (OPS_ALERT_EMAIL), so nothing is emailed about these cases. Watch this page."} Cases and holds are recorded either way.</Notice>
              )}
            </div>
            {cases.items.length === 0 ? (
              <EmptyState title="No open provider cases">No refund or dispute is waiting for review.</EmptyState>
            ) : (
              <TableWrap label="Provider cases">
                <table className={tableClass}>
                  <caption className="sr-only">Open provider cases, {cases.total} in total</caption>
                  <thead><tr><Th>Seen</Th><Th>Case</Th><Th>Order</Th><Th>Provider status</Th><Th>Hold</Th><Th>Email</Th>{canRelease && <Th>Action</Th>}</tr></thead>
                  <tbody>
                    {cases.items.map((c) => (
                      <tr key={c.id} className={trClass}>
                        <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(c.createdAt)}</Td>
                        <Td className="min-w-56">{c.kind === "dispute" ? "Dispute" : "Refund"} {c.providerObjectId}<div className="text-xs text-fg-muted">{c.classification.replace(/_/g, " ")} · {c.currency} {(c.amountCents / 100).toFixed(2)}{c.dueBy ? ` · evidence due ${formatDateTime(c.dueBy)}` : ""}</div></Td>
                        <Td>{c.orderId ? <LinkCell href={`/admin/orders/${c.orderId}`}>{c.orderNumber ?? c.orderId.slice(0, 8)}</LinkCell> : "Not matched"}</Td>
                        <Td>{c.providerStatus}</Td>
                        <Td>{c.holdActive ? "Refunds held" : "No hold"}</Td>
                        <Td className="text-xs">{c.delivery === "sent" ? "Handed to the mail provider" : c.delivery === "queued" ? "Queued, not yet sent" : c.delivery === "failed" ? "FAILED to send" : c.delivery === "not_configured" ? "Not configured" : "None"}</Td>
                        {canRelease && <Td><ProviderCaseReleaseControl id={c.id} holds={c.holdActive} providerStatus={c.providerStatus} /></Td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Panel>
        )}
        <Notice tone="info">The system closes some of these by itself when the cause fixes itself (for example a retried fulfilment succeeds). Anything else stays here until an administrator resolves it with a note.</Notice>
        <Panel flush>
          <FilterForm action="/admin/exceptions" active={Boolean(status)}>
            <SelectField name="status" label="Status" value={status} options={opts(["open", "resolved"])} />
          </FilterForm>
          {list.items.length === 0 ? (
            <EmptyState title={status ? "Nothing matches" : "No exceptions"}>{status ? "Remove the filter to see everything." : "Nothing needs attention right now."}</EmptyState>
          ) : (
            <TableWrap label="Exceptions">
              <table className={tableClass}>
                <caption className="sr-only">Exceptions, {list.total} in total</caption>
                <thead><tr><Th>Raised</Th><Th>Severity</Th><Th>Problem</Th><Th>Order</Th><Th>Status</Th>{canResolve && <Th>Action</Th>}</tr></thead>
                <tbody>
                  {list.items.map((e) => (
                    <tr key={e.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(e.createdAt)}</Td>
                      <Td><StatusBadge value={e.severity} /></Td>
                      <Td className="min-w-64">{e.summary}<div className="text-xs text-fg-muted">{e.type}</div>{e.resolutionNote && <div className="text-xs text-fg-muted">Resolved by {e.resolvedBy}: {e.resolutionNote}</div>}</Td>
                      <Td>{e.orderId ? <LinkCell href={`/admin/orders/${e.orderId}`}>{e.orderId.slice(0, 8)}</LinkCell> : "—"}</Td>
                      <Td><StatusBadge value={e.status} /></Td>
                      {canResolve && (
                        <Td>
                          {e.status === "open" ? (
                            <div className="flex flex-wrap gap-2">
                              {deadEmailId(e) && <EmailRetryControl outboxId={deadEmailId(e)!} />}
                              <ExceptionResolveControl id={e.id} summary={e.summary} />
                            </div>
                          ) : (
                            "—"
                          )}
                        </Td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/exceptions" params={sp} page={list.page} pageCount={list.pageCount} pageSize={list.pageSize} shown={list.items.length} total={list.total} />
        </Panel>
      </div>
    );
  });
}
