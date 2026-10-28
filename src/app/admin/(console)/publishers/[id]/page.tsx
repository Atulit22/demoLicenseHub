import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DeleteRecord, NamedForm } from "@/components/admin/CatalogueForms";
import { EmptyState, KV, LinkCell, PageHead, Panel, Readiness, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Publisher" };

export default function PublisherPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the publisher" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("catalogue:read", async (ctx) => {
    const p = await q.publisherDetail(ctx, id);
    if (!p) notFound();
    const canWrite = can(ctx, "catalogue:write");
    return (
      <>
        <PageHead back={{ href: "/admin/publishers", label: "Publishers" }} title={p.name} description={<span className="font-mono">{p.slug}</span>} />
        <div className="space-y-4">
          <Panel title="Details">
            <KV columns={3} items={[{ label: "Product families", value: p.familyCount }, { label: "Products", value: p.productCount }, { label: "Created", value: formatDate(p.createdAt) }]} />
            <div className="mt-4 border-t border-line pt-4">
              <NamedForm kind="publisher" mode="edit" endpoint={`/api/admin/publishers/${p.id}`} initial={{ slug: p.slug, name: p.name, description: p.description }} readOnly={!canWrite} />
            </div>
          </Panel>

          <Panel title="Products" flush description={p.productCount > p.products.length ? `The first ${p.products.length} of ${p.productCount}.` : undefined}>
            {p.products.length === 0 ? (
              <EmptyState title="No products">This publisher has no products in the catalogue.</EmptyState>
            ) : (
              <TableWrap label="Products of this publisher">
                <table className={tableClass}>
                  <thead>
                    <tr><Th>Product</Th><Th>SKU</Th><Th>Status</Th><Th>Orderability</Th></tr>
                  </thead>
                  <tbody>
                    {p.products.map((v) => (
                      <tr key={v.id} className={trClass}>
                        <Td><LinkCell href={`/admin/products/${v.id}`}>{v.name}</LinkCell>{v.variantLabel && <span className="text-fg-muted"> · {v.variantLabel}</span>}</Td>
                        <Td mono>{v.sku ?? <span className="font-sans text-fg-subtle">None</span>}</Td>
                        <Td><StatusBadge value={v.status} /></Td>
                        <Td><Readiness value={v.readiness} /></Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Panel>

          {can(ctx, "catalogue:delete") && (
            <Panel title="Delete publisher" description="Only possible while no product family belongs to it.">
              <DeleteRecord kind="publisher" endpoint={`/api/admin/publishers/${p.id}`} name={p.name} then="/admin/publishers" />
            </Panel>
          )}
        </div>
      </>
    );
  });
}
