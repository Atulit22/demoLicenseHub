import { Suspense } from "react";
import { CheckoutReturn } from "@/components/basket/CheckoutReturn";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Order status", robots: { index: false } };

export default function CheckoutReturnPage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Your order">What happened with your payment.</PageHeader>
      <div className="pt-6">
        <Suspense fallback={<div className="h-40 rounded-store bg-surface-muted" aria-hidden />}>
          <CheckoutReturn />
        </Suspense>
      </div>
    </div>
  );
}
