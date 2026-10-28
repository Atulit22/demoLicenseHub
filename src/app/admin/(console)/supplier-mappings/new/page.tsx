import { Suspense } from "react";
import { MappingForm } from "@/components/admin/SupplyForms";
import { EmptyState, Notice, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard } from "../../_lib/guard";

export const metadata = { title: "New supplier mapping" };

export default function NewMappingPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/supplier-mappings", label: "Supplier mappings" }} title="New supplier mapping" description="Record a supplier’s SKU and, when it is mapped, the LicenseHub product it stands for." />
      <Suspense fallback={<TableSkeleton rows={4} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("supplier:map", async (ctx) => {
    const suppliers = await q.supplierChoices(ctx);
    if (suppliers.length === 0) {
      return (
        <Panel flush>
          <EmptyState title="No suppliers configured">Add a supplier first. Connect an authorized supplier before importing commercial inventory.</EmptyState>
        </Panel>
      );
    }
    return (
      <div className="space-y-4">
        <Notice tone="info">Only a commercial product can be mapped. Mapping does not by itself make a product sellable: the supplier must also be active with a confirmed agreement, and the product needs a LicenseHub price and availability.</Notice>
        <Panel>
          <MappingForm mode="create" suppliers={suppliers} />
        </Panel>
      </div>
    );
  });
}
