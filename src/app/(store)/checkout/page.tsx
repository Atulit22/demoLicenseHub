import { Suspense } from "react";
import { CheckoutFlow } from "@/components/basket/CheckoutFlow";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Checkout", robots: { index: false, follow: false } };

export default function CheckoutPage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Checkout">Review your basket, confirm your billing details and pay.</PageHeader>
      <div className="pt-6">
        <Suspense fallback={<div className="h-64 rounded-store bg-surface-muted" aria-hidden />}>
          <CheckoutFlow />
        </Suspense>
      </div>
    </div>
  );
}
