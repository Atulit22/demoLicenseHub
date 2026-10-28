import { Suspense } from "react";
import { NamedForm } from "@/components/admin/CatalogueForms";
import { PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { guard } from "../../_lib/guard";

export const metadata = { title: "New category" };

export default function NewCategoryPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/categories", label: "Categories" }} title="New category" description="Subcategories are added on the category’s own page once it exists." />
      <Suspense fallback={<TableSkeleton rows={3} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("catalogue:write", () => (
    <Panel>
      <NamedForm kind="category" mode="create" endpoint="/api/admin/categories" redirectTo={(id) => `/admin/categories/${id}`} />
    </Panel>
  ));
}
