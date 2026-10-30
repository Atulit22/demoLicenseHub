import { Suspense } from "react";
import { ProductCreateForm } from "@/components/admin/ProductCreate";
import { Notice, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard } from "../../_lib/guard";

export const metadata = { title: "New product" };

export default function NewProductPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/products", label: "Products" }} title="New product" description="Creates a draft. A draft is not visible to customers and cannot be ordered until it has a price, availability backed by an authorised supplier, stock, and an approval to go active." />
      <Suspense fallback={<TableSkeleton rows={4} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("catalogue:write", async (ctx) => {
    const options = await q.productFormOptions(ctx);
    if (options.publishers.length === 0 || options.categories.length === 0) {
      return <Notice tone="warning" title="A publisher and a category are needed first">Add a publisher and a category, then create the product.</Notice>;
    }
    return (
      <Panel>
        <ProductCreateForm publishers={options.publishers} categories={options.categories} subcategories={options.subcategories} />
      </Panel>
    );
  });
}
