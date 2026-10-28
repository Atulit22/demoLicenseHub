import { Suspense } from "react";
import { SupplierForm } from "@/components/admin/SupplyForms";
import { PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { guard } from "../../_lib/guard";

export const metadata = { title: "New supplier" };

export default function NewSupplierPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/suppliers", label: "Suppliers" }} title="New supplier" description="Only record a supplier LicenseHub actually works with. Adding one authorises nothing: resale needs the supplier to be active and its written agreement confirmed." />
      <Suspense fallback={<TableSkeleton rows={3} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("supplier:write", () => (
    <Panel>
      <SupplierForm mode="create" />
    </Panel>
  ));
}
