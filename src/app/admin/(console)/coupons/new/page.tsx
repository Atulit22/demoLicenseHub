import { Suspense } from "react";
import { CouponForm } from "@/components/admin/CouponForm";
import { PageHead, Panel, TableSkeleton } from "@/components/admin/ui";
import * as q from "@/server/admin/queries";
import { guard } from "../../_lib/guard";

export const metadata = { title: "New discount code" };

export default function NewCouponPage() {
  return (
    <>
      <PageHead back={{ href: "/admin/coupons", label: "Discount codes" }} title="New discount code" description="The discount is taken off before tax. Once a code has been used on an order, what it takes off can no longer be changed." />
      <Suspense fallback={<TableSkeleton rows={4} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  return guard("coupons:manage", async (ctx) => {
    const o = await q.couponFormOptions(ctx);
    return (
      <Panel>
        <CouponForm mode="create" publishers={o.publishers} categories={o.categories} />
      </Panel>
    );
  });
}
