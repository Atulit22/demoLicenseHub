import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CustomerStatusControl } from "@/components/admin/AccountForms";
import { EmptyState, KV, LinkCell, NotStated, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { AuditHistory } from "../../_lib/AuditHistory";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Customer" };

export default function CustomerPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the customer" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("customers:read", async (ctx) => {
    const data = await q.customerDetail(ctx, id);
    if (!data) notFound();
    const { customer: c, history } = data;
    const canManage = can(ctx, "customers:manage");
    const canOrders = can(ctx, "orders:read");
    return (
      <>
        <PageHead back={{ href: "/admin/customers", label: "Customers" }} title={c.email} description={<span className="flex items-center gap-1.5"><StatusBadge value={c.status} />{c.name}</span>} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Panel title="Account">
              <KV
                columns={3}
                items={[
                  { label: "Email", value: c.email },
                  { label: "Email verified", value: c.emailVerified ? "Yes" : "No" },
                  { label: "Name", value: c.name ?? <NotStated /> },
                  { label: "Phone", value: c.phone ?? <NotStated /> },
                  { label: "Country", value: c.countryCode ?? <NotStated /> },
                  { label: "Registered", value: formatDate(c.createdAt) },
                  { label: "Last active", value: c.lastActiveAt ? formatDateTime(c.lastActiveAt) : "Never" },
                  { label: "Signed-in browsers", value: c.activeSessions },
                  { label: "Carts", value: c.cartCount },
                ]}
              />
            </Panel>

            <Panel title="Saved addresses" description="Shown to support staff only; an order keeps its own copy of the address it used." flush>
              {c.addresses.length === 0 ? (
                <EmptyState title="No saved addresses" />
              ) : (
                <ul className="divide-y divide-line">
                  {c.addresses.map((a) => (
                    <li key={a.id} className="px-4 py-3 text-[13px]">
                      <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{a.kind}{a.isDefault ? " · default" : ""}</p>
                      <p>{a.name}{a.company ? `, ${a.company}` : ""}</p>
                      <p className="text-fg-muted">{[a.line1, a.line2, a.city, a.region, a.postalCode, a.countryCode].filter(Boolean).join(", ")}</p>
                      {a.vatId && <p className="text-fg-muted">VAT ID {a.vatId}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            {canOrders && (
              <Panel title="Recent orders" flush actions={c.orderCount > 0 ? <Link href={`/admin/orders?customer=${c.id}`} className="text-xs text-primary hover:underline">All {c.orderCount}</Link> : undefined}>
                {c.recentOrders.length === 0 ? (
                  <EmptyState title="No orders yet">Orders appear here once commerce is enabled and this customer completes checkout.</EmptyState>
                ) : (
                  <TableWrap label="Recent orders">
                    <table className={tableClass}>
                      <thead><tr><Th>Order</Th><Th>Status</Th><Th align="right">Total</Th><Th>Placed</Th></tr></thead>
                      <tbody>
                        {c.recentOrders.map((o) => (
                          <tr key={o.id} className={trClass}>
                            <Td><LinkCell href={`/admin/orders/${o.id}`}>{o.orderNumber}</LinkCell></Td>
                            <Td><StatusBadge value={o.status} /></Td>
                            <Td align="right">{formatMoney(o.totalCents, o.currency)}</Td>
                            <Td className="whitespace-nowrap text-fg-muted">{formatDate(o.createdAt)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Panel>
            )}
          </div>

          <div className="space-y-4">
            <Panel title="Account status" description="Suspending signs the customer out everywhere and blocks sign-in. Nothing is deleted.">
              {canManage ? <CustomerStatusControl customerId={c.id} status={c.status} email={c.email} /> : <p className="text-[13px] text-fg-muted">You can view this account but not change it.</p>}
            </Panel>
          </div>
        </div>
        {history.length > 0 && <AuditHistory rows={history} />}
      </>
    );
  });
}
