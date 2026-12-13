import { Suspense } from "react";
import { DirectoryList } from "@/components/catalogue/DirectoryList";
import { PublisherItem } from "@/components/catalogue/PublisherItem";
import { PageHeader } from "@/components/layout/PageHeader";
import { getPublisherEntries } from "@/lib/catalogue";

export const metadata = { title: "Software publishers", description: "Browse software licences by publisher. Each listing states the licence type, term and platform up front, and says plainly when a product is for reference only." };

export default function PublishersPage() {
  return (
    <Suspense fallback={<div className="store-container py-10" aria-hidden><div className="min-h-svh rounded-store bg-surface-muted" /></div>}>
      <Publishers />
    </Suspense>
  );
}

async function Publishers() {
  const entries = await getPublisherEntries();
  return (
    <div className="store-container pb-16">
      <PageHeader title="Publishers">
        Software publishers in the catalogue. The number is how many products each one has.
      </PageHeader>
      <div className="pt-6">
        <DirectoryList>
          {entries.map((p) => (
            <PublisherItem key={p.slug} entry={p} />
          ))}
        </DirectoryList>
      </div>
    </div>
  );
}
