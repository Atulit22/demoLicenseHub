import { Suspense } from "react";
import { NamedForm } from "@/components/admin/CatalogueForms";
import { PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { guard } from "../../_lib/guard";

export const metadata = { title: "New publisher" };

export default function NewPublisherPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/publishers", label: "Publishers" }} title="New publisher" description="Only add a publisher that exists. Nothing is invented here, and adding one does not authorise LicenseHub to resell its products." />
      <Suspense fallback={<TableSkeleton rows={3} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("catalogue:write", () => (
    <Panel>
      <NamedForm kind="publisher" mode="create" endpoint="/api/admin/publishers" redirectTo={(id) => `/admin/publishers/${id}`} />
    </Panel>
  ));
}
