import { PageHeader } from "@/components/layout/PageHeader";
import { LEGAL_PAGES, refundsPublished } from "@/lib/legal";
import { site } from "@/lib/site";

// The Refund and withdrawal policy. The approved wording lives in src/lib/legal.ts (LEGAL_PAGES). Until it is supplied this page says so
// instead of showing invented terms; the checkout's own withdrawal acknowledgement is separate (LEGAL.withdrawalNotice).
export const metadata = { title: "Refunds and withdrawal", description: "The refund and withdrawal policy for software licences ordered from Tresbizz.", alternates: { canonical: "/refunds" } };

export default function RefundsPage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Refunds and withdrawal">How refunds and the right of withdrawal work for orders placed with {site.name}.</PageHeader>
      {refundsPublished() ? (
        <section className="space-y-4 py-8 text-sm leading-relaxed text-fg-muted">
          {LEGAL_PAGES.refundPolicy.map((paragraph, i) => (
            <p key={i}>{paragraph}</p>
          ))}
          <p className="pt-4 text-xs">Version {LEGAL_PAGES.refundVersion}</p>
        </section>
      ) : (
        <section className="py-8">
          <p className="rounded-store-sm border border-line bg-surface-muted px-4 py-3 text-sm text-fg-muted" role="status">
            Our refund and withdrawal policy has not been published yet. Please check back before placing an order.
          </p>
        </section>
      )}
    </div>
  );
}
