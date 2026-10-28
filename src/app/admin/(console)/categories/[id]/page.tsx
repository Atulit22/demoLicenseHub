import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DeleteRecord, NamedForm, SubcategoryManager } from "@/components/admin/CatalogueForms";
import { KV, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { formatDate } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";

export const metadata = { title: "Category" };

export default function CategoryPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the category" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("catalogue:read", async (ctx) => {
    const c = await q.categoryDetail(ctx, id);
    if (!c) notFound();
    const canWrite = can(ctx, "catalogue:write");
    const canDelete = can(ctx, "catalogue:delete");
    return (
      <>
        <PageHead back={{ href: "/admin/categories", label: "Categories" }} title={c.name} description={<span className="font-mono">{c.slug}</span>} />
        <div className="space-y-4">
          <Panel title="Details">
            <KV columns={3} items={[{ label: "Subcategories", value: c.subcategoryCount }, { label: "Product families", value: c.familyCount }, { label: "Products", value: <Link href={`/admin/products?category=${c.id}`} className="text-primary hover:underline">{c.productCount}</Link> }, { label: "Created", value: formatDate(c.createdAt) }]} />
            <div className="mt-4 border-t border-line pt-4">
              <NamedForm kind="category" mode="edit" endpoint={`/api/admin/categories/${c.id}`} initial={{ slug: c.slug, name: c.name, description: c.description }} readOnly={!canWrite} />
            </div>
          </Panel>

          <Panel title="Subcategories" description="A subcategory belongs to exactly this category. One that product families still use cannot be deleted.">
            <SubcategoryManager categoryId={c.id} items={c.subcategories.map((s) => ({ id: s.id, slug: s.slug, name: s.name, familyCount: s.familyCount }))} canWrite={canWrite} canDelete={canDelete} />
          </Panel>

          {canDelete && (
            <Panel title="Delete category" description="Only possible while it has no subcategories and no product families, so nothing is left without a category.">
              <DeleteRecord kind="category" endpoint={`/api/admin/categories/${c.id}`} name={c.name} then="/admin/categories" />
            </Panel>
          )}
        </div>
      </>
    );
  });
}
