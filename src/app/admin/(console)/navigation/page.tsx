import { Suspense } from "react";
import { NavigationEditor } from "@/components/admin/NavigationEditor";
import { Badge, Notice, PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { NAV_LIMITS } from "@/lib/navigationConfig";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard } from "../_lib/guard";

export const metadata = { title: "Storefront menus" };

export default function NavigationPage() {
  return (
    <>
      <PageHead title="Storefront menus" description="The header menus: their names, order, links and the products they list. Changes show on the storefront without a deployment." />
      <Suspense fallback={<TableSkeleton rows={6} label="Loading menus" />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("settings:read", async (ctx) => {
    const nav = await q.navigationConfig(ctx);
    return (
      <div className="space-y-4">
        <Notice tone="info" title="What you can and cannot change">
          Names, order, product slugs and links are yours to change. Links must stay on this site (a path starting with a single &quot;/&quot;). Prices, stock and discounts are never stored
          here: a product is named by its slug and its price and availability come from the catalogue. Up to {NAV_LIMITS.menus} menus, {NAV_LIMITS.sections} sections each, {NAV_LIMITS.itemsPerSection} items per section.
        </Notice>
        <Panel
          title="Menus"
          actions={<Badge tone={nav.source === "custom" ? "info" : "neutral"}>{nav.source === "custom" ? "Custom menus" : "Built-in menus"}</Badge>}
          description={nav.updatedAt ? `Last changed ${formatDateTime(nav.updatedAt)}${nav.updatedBy ? ` by ${nav.updatedBy}` : ""}` : "Nothing has been customised yet."}
        >
          <NavigationEditor initial={JSON.stringify(nav.menus, null, 2)} source={nav.source} readOnly={!can(ctx, "settings:manage")} />
        </Panel>
      </div>
    );
  });
}
