import { Suspense } from "react";
import { LicenceImportForm } from "@/components/admin/LicenceImportForm";
import { Notice, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard } from "../../_lib/guard";

export const metadata = { title: "Import licence keys" };

export default function ImportLicencesPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/licences", label: "Licence inventory" }} title="Import licence keys" description="Add keys that a supplier has supplied. Every key is encrypted before it is stored, duplicates are refused, and the import is recorded in the audit log without any key in it." />
      <Suspense fallback={<TableSkeleton rows={3} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("licences:manage", async (ctx) => {
    const products = (await q.stockableProducts(ctx)).map((p) => ({ slug: p.slug, label: `${p.name}${p.variantLabel ? ` (${p.variantLabel})` : ""}${p.sku ? ` · ${p.sku}` : ""}` }));
    return (
    <div className="space-y-4">
      <Panel>
        <LicenceImportForm products={products} />
      </Panel>
      <Notice tone="info">Only commercial products can hold stock. Keys are never shown again after import: the inventory lists a mask, and keys leave the system only inside the fulfilment transaction.</Notice>
    </div>
    );
  });
}
