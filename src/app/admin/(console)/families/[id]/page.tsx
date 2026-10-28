import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { FamilyForm } from "@/components/admin/CatalogueForms";
import { EmptyState, KV, LinkCell, Mono, PageHead, Panel, Readiness, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDate, formatMoney } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Product family" };

export default function FamilyPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the product family" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("catalogue:read", async (ctx) => {
    const data = await q.familyDetail(ctx, id);
    if (!data) notFound();
    const { family: f, options } = data;
    const canWrite = can(ctx, "catalogue:write");
    return (
      <>
        <PageHead back={{ href: "/admin/families", label: "Product families" }} title={f.sampleNames[0] ?? f.catalogueFamilyId} description={<Mono>{f.catalogueFamilyId}</Mono>} />
        <div className="space-y-4">
          <Panel title="Placement" description="Where this family sits in the catalogue. Every variant below follows it.">
            <KV
              columns={3}
              items={[
                { label: "Publisher", value: <LinkCell href={`/admin/publishers/${f.publisher.id}`}>{f.publisher.name}</LinkCell> },
                { label: "Category", value: f.category.name },
                { label: "Subcategory", value: f.subcategory?.name ?? "None" },
                { label: "Variants", value: f.variantCount },
                { label: "Created", value: formatDate(f.createdAt) },
                { label: "Updated", value: formatDate(f.updatedAt) },
              ]}
            />
            <div className="mt-4 border-t border-line pt-4">
              <FamilyForm familyId={f.id} current={{ publisherId: f.publisher.id, categoryId: f.category.id, subcategoryId: f.subcategory?.id ?? null }} publishers={options.publishers} categories={options.categories} subcategories={options.subcategories} readOnly={!canWrite} />
            </div>
          </Panel>

          <Panel title="Variants" flush description="Each variant has its own SKU, price and availability.">
            {f.variants.length === 0 ? (
              <EmptyState title="No variants">This family has no products.</EmptyState>
            ) : (
              <TableWrap label="Variants of this family">
                <table className={tableClass}>
                  <thead>
                    <tr><Th>Variant</Th><Th>SKU</Th><Th>Price</Th><Th>Availability</Th><Th>Status</Th><Th>Orderability</Th></tr>
                  </thead>
                  <tbody>
                    {f.variants.map((v) => (
                      <tr key={v.id} className={trClass}>
                        <Td><LinkCell href={`/admin/products/${v.id}`}>{v.variantLabel ?? v.name}</LinkCell>{v.variantLabel && <div className="text-xs text-fg-muted">{v.name}</div>}</Td>
                        <Td mono>{v.sku ?? <span className="font-sans text-fg-subtle">None</span>}</Td>
                        <Td>{v.priceState === "priced" && v.price ? formatMoney(v.price.sellingPriceCents, v.price.currency) : v.priceState === "reference-only" && v.price ? <span className="text-fg-muted">Ref. {formatMoney(v.price.referencePriceCents, v.price.currency)}</span> : <span className="text-fg-subtle">Unpriced</span>}</Td>
                        <Td><StatusBadge value={v.availability} /></Td>
                        <Td><StatusBadge value={v.status} /></Td>
                        <Td><Readiness value={v.readiness} /></Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Panel>
          <p className="text-xs text-fg-muted">Variant slugs and ids are stable and are not editable. <Link href={`/admin/products?family=${f.id}`} className="text-primary hover:underline">Open these variants in the product list</Link>.</p>
        </div>
      </>
    );
  });
}
