import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AgreementControl, SupplierForm } from "@/components/admin/SupplyForms";
import { AUTHORISATION_TEXT, Badge, EmptyState, KV, LinkCell, Mono, Notice, PageHead, Pager, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { AuditHistory } from "../../_lib/AuditHistory";
import { guard, idOf, type IdParams, type SP } from "../../_lib/guard";

export const metadata = { title: "Supplier" };

export default function SupplierPage({ params, searchParams }: { params: IdParams; searchParams: SP }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the supplier" />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: { params: IdParams; searchParams: SP }) {
  const id = await idOf(params);
  return guard("supplier:read", async (ctx) => {
    const sp = await searchParams;
    const data = await q.supplierDetail(ctx, id, sp);
    if (!data) notFound();
    const { supplier: s, mappings, history } = data;
    const canWrite = can(ctx, "supplier:write");
    return (
      <>
        <PageHead back={{ href: "/admin/suppliers", label: "Suppliers" }} title={s.name} description={<span className="flex flex-wrap items-center gap-1.5"><Mono>{s.slug}</Mono><Badge tone={s.active ? "success" : "neutral"}>{s.active ? "Active" : "Inactive"}</Badge><Badge tone={s.agreementConfirmed ? "success" : "warning"}>{s.agreementConfirmed ? "Agreement confirmed" : "Agreement not confirmed"}</Badge></span>} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Panel title="Details">
              <SupplierForm mode="edit" supplierId={s.id} initial={{ slug: s.slug, name: s.name, type: s.type, active: s.active }} readOnly={!canWrite} />
              {!canWrite && <p className="mt-3 text-xs text-fg-muted">Suppliers move money, so changing them needs the supplier permission.</p>}
            </Panel>

            <Panel title="Supplier products" flush description="The supplier’s own SKUs and where they are mapped to a Tresbizz product.">
              {mappings.items.length === 0 ? (
                <EmptyState title="No supplier products" action={can(ctx, "supplier:map") ? <Link href="/admin/supplier-mappings/new" className="text-[13px] text-primary hover:underline">Add a mapping</Link> : undefined}>
                  Nothing has been imported or mapped for this supplier.
                </EmptyState>
              ) : (
                <>
                  <TableWrap label="Supplier products">
                    <table className={tableClass}>
                      <thead>
                        <tr><Th>Supplier SKU</Th><Th>Tresbizz product</Th><Th>Mapping</Th><Th>Authorisation</Th><Th align="right">Cost</Th></tr>
                      </thead>
                      <tbody>
                        {mappings.items.map((m) => (
                          <tr key={m.id} className={trClass}>
                            <Td><LinkCell href={`/admin/supplier-mappings/${m.id}`}>{m.supplierSku}</LinkCell>{m.supplierName && <div className="text-xs text-fg-muted">{m.supplierName}</div>}</Td>
                            <Td>{m.variant ? <Link href={`/admin/products/${m.variant.id}`} className="hover:underline">{m.variant.name}</Link> : <span className="text-fg-subtle">Not mapped</span>}</Td>
                            <Td><StatusBadge value={m.mappingStatus} /></Td>
                            <Td>{AUTHORISATION_TEXT[m.authorisation]}</Td>
                            <Td align="right">{m.cost ? formatMoney(m.cost.costCents, m.cost.currency) : <span className="text-fg-subtle">None</span>}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pager path={`/admin/suppliers/${s.id}`} params={sp} page={mappings.page} pageCount={mappings.pageCount} pageSize={mappings.pageSize} shown={mappings.items.length} total={mappings.total} />
                </>
              )}
            </Panel>
          </div>

          <div className="space-y-4">
            <Panel title="Resale agreement" description="Nothing sells through a supplier without a written agreement that allows Tresbizz to resell.">
              <p className="mb-3 text-[13px]">{s.agreementConfirmed ? "A signed agreement is recorded as on file." : "No agreement is recorded as on file."}</p>
              <AgreementControl supplierId={s.id} confirmed={s.agreementConfirmed} readOnly={!canWrite} />
            </Panel>
            <Panel title="Credentials">
              <p className="text-[13px] text-fg-muted">Supplier credentials are not configured.</p>
              <p className="mt-1 text-xs text-fg-subtle">No credential is stored or shown by this application. A feed integration will add secure storage before it asks for one.</p>
            </Panel>
            <Panel title="Summary">
              <KV
                columns={1}
                items={[
                  { label: "Type", value: humanize(s.type) },
                  { label: "Supplier products", value: s.mappings.total },
                  { label: "Mapped", value: s.mappings.mapped },
                  { label: "Unmapped / rejected", value: `${s.mappings.unmapped} / ${s.mappings.rejected}` },
                  { label: "Licence keys held", value: s.licenceKeys },
                  { label: "Created", value: formatDate(s.createdAt) },
                  { label: "Updated", value: formatDateTime(s.updatedAt) },
                ]}
              />
            </Panel>
            {!s.active && !s.agreementConfirmed && <Notice tone="info">This supplier authorises nothing until it is active and its agreement is confirmed.</Notice>}
          </div>
        </div>
        {history.length > 0 && <AuditHistory rows={history} />}
      </>
    );
  });
}
