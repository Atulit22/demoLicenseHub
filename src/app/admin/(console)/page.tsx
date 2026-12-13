import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Badge, Notice, PageHead, Panel, StatCard, StatusBadge, TableSkeleton } from "@/components/admin/ui";
import { formatDateTime, formatMoney, humanize } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard } from "./_lib/guard";

export const metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <>
      <PageHead title="Dashboard" description="Live counts from the database. A figure that is zero is shown as zero: nothing on this page is estimated or made up." />
      <Suspense fallback={<TableSkeleton rows={6} label="Loading the dashboard" />}>
        <Content />
      </Suspense>
    </>
  );
}

function Row({ label, value, href, note }: { label: string; value: ReactNode; href?: string; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-1.5 text-[13px] last:border-b-0">
      <dt className="text-fg-muted">{href ? <Link href={href} className="hover:text-fg hover:underline">{label}</Link> : label}{note && <span className="ml-1.5 text-[11px] text-fg-subtle">{note}</span>}</dt>
      <dd className="font-medium tabular-nums text-fg">{value}</dd>
    </div>
  );
}

const state = (ok: boolean, yes: string, no: string) => <Badge tone={ok ? "success" : "neutral"}>{ok ? yes : no}</Badge>;

async function Content() {
  return guard("dashboard:read", async (ctx) => {
    const { counts: c, config, recentAudit, alerts, recentOrders, revenue, support, lowStockThreshold, readiness } = await q.dashboard(ctx);
    const link = (permission: Parameters<typeof can>[1], href: string) => (can(ctx, permission) ? href : undefined);
    return (
      <div className="space-y-4">
        <Notice tone={config.commerce.enabled ? "warning" : "info"} title={config.commerce.enabled ? "Commerce is switched on" : "Commerce is switched off"}>
          {config.commerce.enabled
            ? "Customers can place orders. This is controlled by the deployment environment."
            : "Nobody can place an order. The catalogue holds publisher reference records only; none is priced, stocked or authorised for resale."}
        </Notice>

        {readiness && !readiness.requiredReady && (
          <Notice tone="warning" title={`${readiness.requiredOpen} thing${readiness.requiredOpen === 1 ? "" : "s"} must be settled before real orders are taken`}>
            {readiness.items.filter((x) => x.required && x.state !== "ready").map((x) => x.label).join(", ")}.{" "}
            <Link href="/admin/configuration" className="underline">See what is missing and where to set it</Link>
          </Notice>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard label="Revenue" value={revenue && revenue.length ? revenue.map((r) => formatMoney(r.totalCents, r.currency)).join(" · ") : null} note={revenue ? "Paid orders, net of confirmed refunds" : "Needs orders access"} />
          <StatCard label="Orders" value={can(ctx, "orders:read") ? (c.commerce.orders || null) : null} href={link("orders:read", "/admin/orders")} />
          <StatCard label="Customers" value={c.customers.registered || null} href={link("customers:read", "/admin/customers")} />
          <StatCard label="Products" value={c.catalogue.total || null} note={`${c.catalogue.commercial} commercial`} href={link("catalogue:read", "/admin/products")} />
          <StatCard label="Available keys" value={can(ctx, "licences:read") ? (c.licences.available || null) : null} href={link("licences:read", "/admin/inventory")} />
        </div>

        {support && (support.open > 0 || support.pendingRefunds > 0 || support.openLicenceReports > 0) && (
          <Notice tone="warning" title="Customers are waiting">
            {support.open > 0 && <Link href="/admin/support?status=open" className="mr-4 underline">{support.open} support request{support.open === 1 ? "" : "s"} waiting for a reply</Link>}
            {support.openLicenceReports > 0 && <Link href="/admin/support?category=licence_key&status=open" className="mr-4 underline">{support.openLicenceReports} licence key report{support.openLicenceReports === 1 ? "" : "s"} to review</Link>}
            {support.pendingRefunds > 0 && <Link href="/admin/support?refund=pending" className="underline">{support.pendingRefunds} refund request{support.pendingRefunds === 1 ? "" : "s"} to decide</Link>}
          </Notice>
        )}

        <div className="flex flex-wrap gap-2 text-[13px]">
          {([["catalogue:write", "/admin/products/new", "Add product"], ["licences:manage", "/admin/licences/import", "Import licence keys"], ["orders:read", "/admin/orders", "View orders"], ["coupons:manage", "/admin/coupons/new", "New discount code"], ["reports:read", "/admin/reports", "Sales report"], ["catalogue:write", "/admin/publishers/new", "Add publisher"]] as const).map(([permission, href, label]) =>
            can(ctx, permission) ? <Link key={href} href={href} className="inline-flex h-9 items-center rounded-store-sm border border-line-strong bg-surface px-3 font-medium hover:bg-surface-muted">{label}</Link> : null,
          )}
        </div>

        {(alerts || recentOrders) && (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {alerts && (
              <Panel title="Inventory alerts" description={`Active commercial products at or below their low-stock level (default ${lowStockThreshold} keys, set in Business settings).`} flush actions={link("licences:read", "/admin/licences") ? <Link href="/admin/licences" className="text-xs text-primary hover:underline">Inventory</Link> : undefined}>
                {alerts.length === 0 ? (
                  <p className="px-4 py-3 text-[13px] text-fg-muted">No stock alerts. Every active commercial product is above its low-stock level, or none is active yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {alerts.map((a) => (
                      <li key={a.variantId} className="flex items-center gap-3 px-4 py-2 text-[13px]">
                        <Badge tone={a.available === 0 ? "danger" : "warning"}>{a.available === 0 ? "Out of stock" : "Low stock"}</Badge>
                        <Link href={"/admin/products/" + a.variantId} className="min-w-0 truncate hover:underline">{a.name}{a.variantLabel ? " (" + a.variantLabel + ")" : ""}</Link>
                        <span className="ml-auto whitespace-nowrap tabular-nums text-fg-muted">{a.available} remaining</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            )}
            {recentOrders && (
              <Panel title="Recent orders" description={revenue && revenue.length ? "Revenue, net of confirmed refunds: " + revenue.map((r) => formatMoney(r.totalCents, r.currency)).join(" · ") : "No paid orders yet."} flush actions={<Link href="/admin/orders" className="text-xs text-primary hover:underline">All orders</Link>}>
                {recentOrders.length === 0 ? (
                  <p className="px-4 py-3 text-[13px] text-fg-muted">No orders yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {recentOrders.map((o) => (
                      <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-[13px]">
                        <Link href={"/admin/orders/" + o.id} className="font-mono text-xs hover:underline">{o.orderNumber}</Link>
                        <span className="min-w-0 truncate text-fg-muted">{o.customer.email}</span>
                        <StatusBadge value={o.paymentStatus} />
                        <StatusBadge value={o.status} />
                        <span className="ml-auto whitespace-nowrap tabular-nums">{formatMoney(o.totalCents, o.currency)}</span>
                        <span className="whitespace-nowrap text-xs text-fg-muted">{formatDateTime(o.createdAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Panel title="Catalogue">
            <dl>
              <Row label="Products" value={c.catalogue.total} href={link("catalogue:read", "/admin/products")} />
              <Row label="Reference (publisher information)" value={c.catalogue.reference} href={link("catalogue:read", "/admin/products?origin=reference")} />
              <Row label="Commercial" value={c.catalogue.commercial} href={link("catalogue:read", "/admin/products?origin=commercial")} />
              <Row label="Commercial and active" value={c.catalogue.active} href={link("catalogue:read", "/admin/products?origin=commercial&status=active")} />
              <Row label="Without a price" value={c.catalogue.unpriced} href={link("catalogue:read", "/admin/products?price=unpriced")} />
              <Row label="Not available or unknown" value={c.catalogue.unavailable} href={link("catalogue:read", "/admin/availability")} />
              <Row label="Pending review" value={c.catalogue.pendingReview} href={link("catalogue:read", "/admin/products?status=pending_review")} />
            </dl>
          </Panel>

          <Panel title="Supply">
            <dl>
              <Row label="Suppliers" value={c.supply.suppliers} href={link("supplier:read", "/admin/suppliers")} />
              <Row label="Active suppliers" value={c.supply.activeSuppliers} />
              <Row label="Agreements confirmed" value={c.supply.confirmedAgreements} />
              <Row label="Supplier products" value={c.supply.mappings} href={link("supplier:read", "/admin/supplier-mappings")} />
              <Row label="Mapped" value={c.supply.mapped} href={link("supplier:read", "/admin/supplier-mappings?status=mapped")} />
              <Row label="Unmapped" value={c.supply.unmapped} href={link("supplier:read", "/admin/supplier-mappings?status=unmapped")} />
            </dl>
            {c.supply.suppliers === 0 && <p className="mt-3 text-xs text-fg-muted">No suppliers configured. Connect an authorized supplier before importing commercial inventory.</p>}
          </Panel>

          <Panel title="Commerce">
            <dl>
              <Row label="Open carts" value={c.commerce.openCarts} />
              <Row label="Orders" value={c.commerce.orders} href={link("orders:read", "/admin/orders")} />
              <Row label="Fulfilled orders" value={c.commerce.fulfilledOrders} />
              <Row label="Payments" value={c.commerce.payments} href={link("payments:read", "/admin/payments")} />
              <Row label="Pending payments" value={c.commerce.pendingPayments} />
            </dl>
            {c.commerce.orders === 0 && <p className="mt-3 text-xs text-fg-muted">No orders yet. Orders appear once commerce is enabled and customers complete checkout.</p>}
          </Panel>

          <Panel title="Customers">
            <dl>
              <Row label="Registered customers" value={c.customers.registered} href={link("customers:read", "/admin/customers")} />
              <Row label="Suspended" value={c.customers.suspended} href={link("customers:read", "/admin/customers?status=suspended")} />
              <Row label="Administrators (active)" value={c.admins.active} href={link("admins:read", "/admin/admin-users")} />
            </dl>
          </Panel>

          <Panel title="Licence inventory">
            <dl>
              <Row label="Total keys held" value={c.licences.total} href={link("licences:read", "/admin/licences")} />
              <Row label="Available" value={c.licences.available} />
              <Row label="Reserved" value={c.licences.reserved} />
              <Row label="Assigned or delivered" value={c.licences.assigned + c.licences.delivered} href={link("licences:read", "/admin/licences/assignments")} />
              <Row label="Invalid or revoked" value={c.licences.invalid} />
            </dl>
            {c.licences.total === 0 && <p className="mt-3 text-xs text-fg-muted">No licence inventory. It appears after an authorized supplier or internal inventory source is configured.</p>}
          </Panel>

          <Panel title="System" actions={can(ctx, "settings:read") ? <Link href="/admin/configuration" className="text-xs text-primary hover:underline">Details</Link> : undefined}>
            <dl>
              <Row label="Commerce" value={state(config.commerce.enabled, "On", "Off")} />
              <Row label="Payment provider" value={state(false, "Connected", "Not connected")} />
              <Row label="Database" value={config.database.reachable ? <Badge tone="success">Reachable</Badge> : <Badge tone="danger">Unreachable</Badge>} />
              <Row label="Tax rules" value={state(config.tax.rules === "configured", "Configured", humanize(config.tax.rules))} />
              <Row label="Email delivery" value={state(false, "Connected", "Not connected")} />
              <Row label="Environment" value={<span className="font-mono text-xs">{config.environment}</span>} />
            </dl>
          </Panel>
        </div>

        {recentAudit.length > 0 && (
          <Panel title="Recent administrative activity" flush actions={<Link href="/admin/audit" className="text-xs text-primary hover:underline">Audit log</Link>}>
            <ul className="divide-y divide-line">
              {recentAudit.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2 text-[13px]">
                  <span className="font-mono text-xs text-fg-muted">{formatDateTime(a.createdAt)}</span>
                  <span className="font-medium">{a.action}</span>
                  <span className="text-fg-muted">{a.entityType}</span>
                  <span className="ml-auto text-xs text-fg-muted">{a.adminEmail}</span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    );
  });
}
