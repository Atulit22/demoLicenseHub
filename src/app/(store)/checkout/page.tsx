import { CheckoutSummary } from "@/components/basket/CheckoutSummary";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Checkout" };

export default function CheckoutPage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Checkout">Review your basket. Online ordering is not open yet, so this page is a summary only.</PageHeader>
      <div className="pt-6">
        <CheckoutSummary />
      </div>
    </div>
  );
}
