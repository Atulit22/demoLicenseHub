import { Suspense } from "react";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { Notice, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard } from "../_lib/guard";

export const metadata = { title: "Business settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHead title="Business settings" description="Who the seller is on invoices, how customers reach support, and when stock is flagged as low. Every field starts empty: nothing about the business is filled in for you." />
      <Suspense fallback={<TableSkeleton rows={6} label="Loading settings" />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("settings:read", async (ctx) => {
    const s = await q.businessSettings(ctx);
    return (
      <div className="space-y-4">
        {s.missing.length > 0 && (
          <Notice tone="warning" title="Invoices are missing seller details">
            Still missing: {s.missing.join(", ")}. Invoices copy these details when they are issued, so fill them in before taking real orders.
          </Notice>
        )}
        <Panel title="Details" description={s.settings.updatedAt ? `Last changed ${formatDateTime(s.settings.updatedAt)}` : undefined}>
          <SettingsForm initial={s.settings} readOnly={!can(ctx, "settings:manage")} />
        </Panel>
      </div>
    );
  });
}
