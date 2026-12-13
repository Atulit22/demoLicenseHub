import { Suspense } from "react";
import { DateField, EmptyState, PageHead, Panel, StatCard, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatMoney } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard, type SP } from "../_lib/guard";

export const metadata = { title: "Reports" };

export default function ReportsPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<><PageHead title="Reports" /><TableSkeleton rows={8} label="Loading the report" /></>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHead title="Reports" description="Sales are dated by when the payment was confirmed; refunds by when the provider confirmed them. Days are UTC. Every figure comes from stored orders, payments and refunds." />
      {await guard("reports:read", async (ctx) => {
        const sp = await searchParams;
        const { report, range } = await q.salesReport(ctx, sp);
        const csv = `/api/admin/reports/sales/csv?from=${range.fromDay}&to=${range.toDay}`;
        const maxDay = Math.max(1, ...report.days.map((d) => d.grossCents));
        return (
          <div className="space-y-4">
            <form action="/admin/reports" className="flex flex-wrap items-end gap-3 rounded-store border border-line bg-surface p-3">
              <DateField name="from" label="From" value={range.fromDay} />
              <DateField name="to" label="To" value={range.toDay} />
              <button type="submit" className="h-9 rounded-store-sm bg-action px-3 text-[13px] font-semibold text-on-action hover:bg-action-hover">Show</button>
              <a href={csv} className="ml-auto inline-flex h-9 items-center rounded-store-sm border border-line-strong bg-surface px-3 text-[13px] font-medium hover:bg-surface-muted">Export orders (CSV)</a>
            </form>
            {report.summary.length === 0 ? (
              <EmptyState title="No sales in this period">Paid orders and confirmed refunds between {range.fromDay} and {range.toDay} will appear here. New customers in the period: {report.newCustomers}.</EmptyState>
            ) : (
              report.summary.map((s) => (
                <div key={s.currency} className="space-y-2">
                  {report.summary.length > 1 && <h2 className="text-[13px] font-semibold">{s.currency}</h2>}
                  {/* each StatCard is its own <dl>; the grid wrapper must not be one (a <dl> cannot nest a <dl>) */}
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <StatCard label="Gross sales" value={formatMoney(s.grossCents, s.currency)} note={`${s.orders} paid order${s.orders === 1 ? "" : "s"} · ${s.units} licence${s.units === 1 ? "" : "s"}`} />
                    <StatCard label="Refunded" value={formatMoney(s.refundedCents, s.currency)} />
                    <StatCard label="Net (gross − refunds)" value={formatMoney(s.netCents, s.currency)} note={`Tax collected ${formatMoney(s.taxCents, s.currency)}`} />
                    <StatCard label="Average order" value={formatMoney(s.averageOrderCents, s.currency)} note={`Discounts given ${formatMoney(s.discountCents, s.currency)} · ${report.newCustomers} new customer${report.newCustomers === 1 ? "" : "s"}`} />
                  </div>
                </div>
              ))
            )}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <Panel title="By day" flush>
                {report.days.length === 0 ? <EmptyState title="Nothing in this period" /> : (
                  <TableWrap label="Sales by day">
                    <table className={tableClass}>
                      <thead><tr><Th>Day</Th><Th align="right">Orders</Th><Th align="right">Gross</Th><Th align="right">Refunded</Th><Th>{" "}</Th></tr></thead>
                      <tbody>
                        {report.days.map((d) => (
                          <tr key={`${d.day}-${d.currency}`} className={trClass}>
                            <Td className="whitespace-nowrap font-mono">{d.day}</Td>
                            <Td align="right">{d.orders}</Td>
                            <Td align="right" className="tabular-nums">{formatMoney(d.grossCents, d.currency)}</Td>
                            <Td align="right" className="tabular-nums text-fg-muted">{d.refundedCents ? formatMoney(d.refundedCents, d.currency) : "—"}</Td>
                            <Td className="w-40"><div className="h-2 rounded-full bg-action/70" style={{ width: `${Math.max(2, Math.round((d.grossCents / maxDay) * 100))}%` }} aria-hidden /></Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Panel>
              <Panel title="Top products" flush description="By revenue (after discounts, including tax).">
                {report.topProducts.length === 0 ? <EmptyState title="Nothing sold in this period" /> : (
                  <TableWrap label="Top products">
                    <table className={tableClass}>
                      <thead><tr><Th>Product</Th><Th align="right">Units</Th><Th align="right">Revenue</Th></tr></thead>
                      <tbody>
                        {report.topProducts.map((p) => (
                          <tr key={`${p.productName}-${p.variantLabel}-${p.currency}`} className={trClass}>
                            <Td>{p.productName}{p.variantLabel && <span className="text-fg-muted"> · {p.variantLabel}</span>}</Td>
                            <Td align="right">{p.units}</Td>
                            <Td align="right" className="tabular-nums">{formatMoney(p.revenueCents, p.currency)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Panel>
            </div>
          </div>
        );
      })}
    </>
  );
}
