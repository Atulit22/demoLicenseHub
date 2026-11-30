import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BatchWithdrawControl } from "@/components/admin/LicenceControls";
import { EmptyState, KV, NotStated, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { AuditHistory } from "../../../_lib/AuditHistory";
import { guard, idOf, type IdParams } from "../../../_lib/guard";

export const metadata = { title: "Import batch" };

export default function BatchPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the import batch" />}>
      <Content params={params} />
    </Suspense>
  );
}

const STATUSES = ["available", "reserved", "assigned", "delivered", "revoked", "invalid"] as const;

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("licences:read", async (ctx) => {
    const data = await q.licenceBatchDetail(ctx, id);
    if (!data) notFound();
    const { batch: b, history } = data;
    const total = STATUSES.reduce((n, s) => n + b.byStatus[s], 0);
    return (
      <>
        <PageHead back={{ href: "/admin/licences/batches", label: "Import batches" }} title={b.purchaseReference ? `Import ${b.purchaseReference}` : `Import of ${formatDateTime(b.createdAt)}`} description={`${b.keyCount} key${b.keyCount === 1 ? "" : "s"} imported by ${b.importedByEmail}`} />
        <div className="space-y-4">
          <Panel title="Provenance" description="Recorded when the keys were imported. It cannot be edited.">
            <KV
              columns={3}
              items={[
                { label: "Imported", value: formatDateTime(b.createdAt) },
                { label: "Imported by", value: b.importedByEmail },
                { label: "Purchase reference", value: b.purchaseReference ?? <NotStated /> },
                { label: "Source file", value: b.sourceName ?? <NotStated /> },
                { label: "Rows in the file", value: b.rowsTotal ?? <NotStated /> },
                { label: "Keys imported", value: b.keyCount },
                { label: "Duplicate", value: b.rowsDuplicate ?? <NotStated /> },
                { label: "Invalid", value: b.rowsInvalid ?? <NotStated /> },
                { label: "Cost per key", value: b.acquisitionCostCents !== null && b.currency ? formatMoney(b.acquisitionCostCents, b.currency) : <NotStated /> },
                { label: "Batch id", value: <span className="font-mono text-xs">{b.id}</span> },
              ]}
            />
          </Panel>

          <Panel title="Where the keys are now" description="Counts by status, read from the inventory." actions={<Link href={`/admin/licences?batch=${b.id}`} className="text-xs text-primary hover:underline">View these keys</Link>}>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-6">
              {STATUSES.map((s) => (
                <div key={s}><dt className="text-[11px] font-medium uppercase tracking-wide text-fg-muted"><StatusBadge value={s} /></dt><dd className="mt-1 text-lg font-semibold tabular-nums">{b.byStatus[s]}</dd></div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-fg-muted">{total} key{total === 1 ? "" : "s"} in the inventory belong to this batch.</p>
            {can(ctx, "licences:manage") && b.byStatus.available > 0 && (
              <div className="mt-4 border-t border-line pt-3">
                <p className="mb-2 text-xs text-fg-muted">If this batch turns out to be bad (a supplier recall, leaked or wrong keys), take its unsold keys out of circulation in one step.</p>
                <BatchWithdrawControl id={b.id} available={b.byStatus.available} reserved={b.byStatus.reserved} sold={b.byStatus.assigned + b.byStatus.delivered} />
              </div>
            )}
          </Panel>

          <Panel title="Products and suppliers" flush>
            {b.byProduct.length === 0 ? (
              <EmptyState title="No keys" />
            ) : (
              <TableWrap label="Keys by product">
                <table className={tableClass}>
                  <thead><tr><Th>Product</Th><Th>Supplier</Th><Th align="right">Keys</Th></tr></thead>
                  <tbody>
                    {b.byProduct.map((p) => (
                      <tr key={`${p.variantId}-${p.supplier?.id ?? "internal"}`} className={trClass}>
                        <Td><Link href={`/admin/products/${p.variantId}`} className="hover:underline">{p.name}</Link></Td>
                        <Td>{p.supplier ? (can(ctx, "supplier:read") ? <Link href={`/admin/suppliers/${p.supplier.id}`} className="hover:underline">{p.supplier.name}</Link> : p.supplier.name) : <span className="text-fg-subtle">Internal</span>}</Td>
                        <Td align="right">{p.keys}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Panel>

          {history && history.length > 0 && <AuditHistory rows={history} />}
        </div>
      </>
    );
  });
}
