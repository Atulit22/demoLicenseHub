import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { CompareView } from "@/components/compare/CompareView";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Compare software", robots: { index: false, follow: false } };

// Static shell: the selected ids live in the browser, and the client view resolves them through the lookup endpoint.
export default function ComparePage() {
  return (
    <div className="store-container pb-16">
      <nav aria-label="Breadcrumb" className="pt-6 text-sm text-fg-muted">
        <ol className="flex flex-wrap items-center gap-1">
          <li><Link href="/" className="hover:text-fg hover:underline">Home</Link></li>
          <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
          <li aria-current="page" className="text-fg">Compare</li>
        </ol>
      </nav>
      <PageHeader title="Compare software">
        Compare licence terms, pricing and key product details side by side. Your selection is kept in this browser only.
      </PageHeader>
      <div className="space-y-4 pt-5">
        <CompareView />
      </div>
    </div>
  );
}
