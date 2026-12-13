import { Suspense } from "react";
import { Badge, EmptyState, KV, Notice, PageHead, Pager, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Jobs" };

const summaryText = (v: unknown): string => (v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).map(([k, n]) => `${k} ${String(n)}`).join(" · ") : "");

export default function JobsPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Jobs" description="Background work the host's scheduler triggers: sending queued email, returning expired holds to stock. Each run is recorded here." />
      <Suspense fallback={<TableSkeleton rows={5} label="Loading jobs" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return guard("settings:read", async (ctx) => {
    const sp = await searchParams;
    const o = await q.jobsOverview(ctx, sp);
    return (
      <div className="space-y-4">
        {!o.schedulerConfigured && (
          <Notice tone="warning" title="No scheduler can call the job endpoint">
            <code className="font-mono text-xs">JOBS_SECRET</code> is not set (32+ characters), so <code className="font-mono text-xs">/api/internal/jobs/&lt;name&gt;</code> answers 503 and nothing runs by itself. See docs/JOBS.md.
          </Notice>
        )}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="Jobs">
            <ul className="divide-y divide-line">
              {o.jobs.map((j) => (
                <li key={j.name} className="py-2 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{j.name}</span>
                    <Badge>{j.every}</Badge>
                    {j.last ? <StatusBadge value={j.last.status} /> : <Badge>Never run</Badge>}
                  </div>
                  <p className="text-xs text-fg-muted">{j.description}</p>
                  {j.last && <p className="text-xs text-fg-subtle">Last started {formatDateTime(j.last.startedAt)}{j.last.error ? ` · ${j.last.error}` : ""}</p>}
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Email queue">
            <KV
              columns={1}
              items={[
                { label: "Waiting to send", value: String(o.queue.pending) },
                { label: "Being sent", value: String(o.queue.sending) },
                { label: "Gave up (dead)", value: o.queue.dead > 0 ? <Badge tone="danger">{o.queue.dead}</Badge> : "0" },
              ]}
            />
            <p className="mt-3 text-xs text-fg-muted">Messages stay queued until a mail provider is configured. A dead message failed every retry and needs a person.</p>
          </Panel>
        </div>
        <Panel flush title="Recent email messages" description="Unsent messages first. Recipients and text are not shown here; a message that gave up is on Admin > Exceptions, where it can be sent again.">
          {o.outbox.length === 0 ? (
            <EmptyState title="No messages yet">Order, refund, support and alert emails appear here once they are queued.</EmptyState>
          ) : (
            <TableWrap label="Email messages">
              <table className={tableClass}>
                <caption className="sr-only">The most recent queued email messages</caption>
                <thead><tr><Th>Queued</Th><Th>Template</Th><Th>Status</Th><Th>Attempts</Th><Th>Order</Th><Th>Sent / next try</Th></tr></thead>
                <tbody>
                  {o.outbox.map((m) => (
                    <tr key={m.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(m.createdAt)}</Td>
                      <Td mono>{m.template}</Td>
                      <Td><StatusBadge value={m.status} /></Td>
                      <Td>{m.attempts}</Td>
                      <Td mono>{m.orderId ? m.orderId.slice(0, 10) : "—"}</Td>
                      <Td className="whitespace-nowrap text-fg-muted">{m.status === "sent" && m.sentAt ? formatDateTime(m.sentAt) : m.status === "dead" ? "gave up" : formatDateTime(m.nextAttemptAt)}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Panel>
        <Panel flush title="Recent runs">
          {o.runs.items.length === 0 ? (
            <EmptyState title="No runs yet">Runs appear here once the scheduler (or an operator) calls a job.</EmptyState>
          ) : (
            <TableWrap label="Job runs">
              <table className={tableClass}>
                <caption className="sr-only">Job runs, {o.runs.total} in total</caption>
                <thead><tr><Th>Started</Th><Th>Job</Th><Th>Trigger</Th><Th>Status</Th><Th>Duration</Th><Th>Result</Th></tr></thead>
                <tbody>
                  {o.runs.items.map((r) => (
                    <tr key={r.id} className={trClass}>
                      <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(r.startedAt)}</Td>
                      <Td mono>{r.jobName}</Td>
                      <Td>{r.trigger}</Td>
                      <Td><StatusBadge value={r.status} /></Td>
                      <Td className="whitespace-nowrap text-fg-muted">{r.durationMs === null ? "—" : `${r.durationMs} ms`}</Td>
                      <Td className="min-w-48 text-xs text-fg-muted">{r.error ?? summaryText(r.summary)}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <Pager path="/admin/jobs" params={sp} page={o.runs.page} pageCount={o.runs.pageCount} pageSize={o.runs.pageSize} shown={o.runs.items.length} total={o.runs.total} />
        </Panel>
      </div>
    );
  });
}
