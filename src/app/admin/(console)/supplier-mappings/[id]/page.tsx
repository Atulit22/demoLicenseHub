import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CostForm, MappingForm } from "@/components/admin/SupplyForms";
import { AUTHORISATION_TEXT, Badge, EmptyState, KV, Mono, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { AuditHistory } from "../../_lib/AuditHistory";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Supplier mapping" };

export default function MappingPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the supplier mapping" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("supplier:read", async (ctx) => {
    const data = await q.mappingDetail(ctx, id);
    if (!data) notFound();
    const { mapping: m, suppliers, history } = data;
    const canMap = can(ctx, "supplier:map");
    const canCost = can(ctx, "pricing:write");
    return (
      <>
        <PageHead back={{ href: "/admin/supplier-mappings", label: "Supplier mappings" }} title={m.supplierSku} description={<span className="flex flex-wrap items-center gap-1.5"><Link href={`/admin/suppliers/${m.supplier.id}`} className="hover:underline">{m.supplier.name}</Link><StatusBadge value={m.mappingStatus} /><Badge tone={m.authorisation === "authorised" ? "success" : "neutral"}>{AUTHORISATION_TEXT[m.authorisation]}</Badge></span>} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Panel title="Mapping" description={canMap ? undefined : "You can view this mapping but not change it."}>
              <MappingForm mode="edit" mappingId={m.id} suppliers={suppliers} readOnly={!canMap} initial={{ supplierId: m.supplier.id, supplierSku: m.supplierSku, supplierName: m.supplierName, variant: m.variant ? { id: m.variant.id, name: m.variant.name } : null, status: m.mappingStatus }} />
            </Panel>

            <Panel title="Supplier cost" flush description="What Tresbizz pays this supplier. Kept apart from every selling price; each entry is added to the history, never overwritten.">
              {canCost && (
                <div className="border-b border-line p-4">
                  <CostForm mappingId={m.id} />
                </div>
              )}
              {m.costHistory.length === 0 ? (
                <EmptyState title="No cost recorded">Margin cannot be worked out until a cost and a Tresbizz selling price are both known.</EmptyState>
              ) : (
                <TableWrap label="Cost history">
                  <table className={tableClass}>
                    <thead><tr><Th>Valid from</Th><Th align="right">Cost</Th></tr></thead>
                    <tbody>
                      {m.costHistory.map((c) => (
                        <tr key={c.id} className={trClass}>
                          <Td className="whitespace-nowrap">{formatDateTime(c.validFrom)}</Td>
                          <Td align="right">{formatMoney(c.costCents, c.currency)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Panel>
          </div>

          <div className="space-y-4">
            <Panel title="Authorisation">
              <KV
                columns={1}
                items={[
                  { label: "Supplier", value: <>{m.supplier.name} <span className="text-fg-muted">({m.supplier.active ? "active" : "inactive"})</span></> },
                  { label: "Agreement", value: m.supplier.agreementConfirmed ? "Confirmed" : "Not confirmed" },
                  { label: "Product origin", value: m.variant ? <StatusBadge value={m.variant.origin} /> : "—" },
                  { label: "Result", value: <Badge tone={m.authorisation === "authorised" ? "success" : "neutral"}>{AUTHORISATION_TEXT[m.authorisation]}</Badge> },
                ]}
              />
              <p className="mt-3 text-xs text-fg-muted">Decided by the domain rule, not by this screen: a mapped commercial product through an active supplier with a confirmed agreement.</p>
            </Panel>
            <Panel title="Supplier availability" description="As reported by the supplier. Separate from Tresbizz’s own availability.">
              {m.availabilityHistory.length === 0 ? (
                <p className="text-[13px] text-fg-muted">The supplier has not reported availability.</p>
              ) : (
                <ul className="space-y-1.5 text-[13px]">
                  {m.availabilityHistory.slice(0, 6).map((a) => (
                    <li key={a.observedAt.toISOString()} className="flex items-center justify-between gap-3">
                      <span><StatusBadge value={a.status} />{a.quantity !== null && <span className="ml-1 text-xs text-fg-muted">{a.quantity}</span>}</span>
                      <Mono>{formatDateTime(a.observedAt)}</Mono>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
        {history.length > 0 && <AuditHistory rows={history} />}
      </>
    );
  });
}
