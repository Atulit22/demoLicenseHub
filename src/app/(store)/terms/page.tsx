import { PageHeader } from "@/components/layout/PageHeader";
import { LEGAL, legalTextsApproved } from "@/lib/legal";
import { site } from "@/lib/site";

// The Terms of Sale that checkout links to. The text and its version live in src/lib/legal.ts (the version is what each order records);
// until the approved wording is supplied this page says so plainly rather than showing invented terms.
export const metadata = { title: "Terms of Sale", description: "The terms of sale that apply to software licences ordered from Tresbizz.", alternates: { canonical: "/terms" } };

export default function TermsPage() {
  const approved = legalTextsApproved();
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Terms of Sale">The terms that apply to orders placed with {site.name}.</PageHeader>
      {approved ? (
        <section className="space-y-4 py-8 text-sm leading-relaxed text-fg-muted">
          {LEGAL.termsOfSale.map((paragraph, i) => (
            <p key={i}>{paragraph}</p>
          ))}
          <h2 className="pt-4 text-lg font-semibold tracking-tight text-fg">Right of withdrawal for digital licences</h2>
          <p>{LEGAL.withdrawalNotice}</p>
          <p className="pt-4 text-xs">Version {LEGAL.termsVersion}</p>
        </section>
      ) : (
        <section className="py-8">
          <p className="rounded-store-sm border border-line bg-surface-muted px-4 py-3 text-sm text-fg-muted" role="status">
            Our Terms of Sale have not been published yet. Please check back before placing an order.
          </p>
        </section>
      )}
    </div>
  );
}
