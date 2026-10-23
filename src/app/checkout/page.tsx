import { CheckoutSummary } from "@/components/basket/CheckoutSummary";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Demo checkout" };

export default function CheckoutPage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Demo checkout">
        <p className="mb-2 font-mono text-xs tracking-[0.08em] text-fg-subtle">DEMO CHECKOUT</p>
        Payments are disabled in this demonstration. No real order will be placed.
      </PageHeader>
      <div className="pt-6">
        <CheckoutSummary />
      </div>
    </div>
  );
}
