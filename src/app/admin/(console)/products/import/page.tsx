import Link from "next/link";
import { Suspense } from "react";
import { ProductImportForm } from "@/components/admin/ProductImportForm";
import { Notice, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { can } from "@/server/admin/pageAuth";
import { guard } from "../../_lib/guard";

export const metadata = { title: "Import products" };

export default function ImportProductsPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/products", label: "Products" }} title="Import products" description="Create many products at once from a CSV or Excel file. Every row is checked before anything is stored, and the products are created together or not at all." actions={<Link href="/admin/products/imports" className="text-[13px] text-primary hover:underline">Import history</Link>} />
      <Suspense fallback={<TableSkeleton rows={3} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("catalogue:write", (ctx) => (
    <div className="space-y-4">
      <Panel>
        <ProductImportForm canPrice={can(ctx, "pricing:write")} />
      </Panel>
      <Notice tone="info">Publishers and categories must already exist: they are matched by slug or exact name and are never created by an import. Products are always created as drafts; images are stored as unverified references and are never shown until their rights are recorded.</Notice>
    </div>
  ));
}
