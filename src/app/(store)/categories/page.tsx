import { Suspense } from "react";
import { CategoryGrid } from "@/components/catalogue/CategoryGrid";
import { PageHeader } from "@/components/layout/PageHeader";
import { getCategoryEntries } from "@/lib/catalogue";

export const metadata = { title: "Software categories", description: "Browse the software catalogue by category: operating systems, office, security, design and more, each with the licence type, term and platform stated up front." };

// The catalogue is read from PostgreSQL per request, so it streams in under <Suspense>.
export default function CategoriesPage() {
  return (
    <Suspense fallback={<div className="store-container py-10" aria-hidden><div className="min-h-svh rounded-store bg-surface-muted" /></div>}>
      <Categories />
    </Suspense>
  );
}

async function Categories() {
  const entries = await getCategoryEntries();
  return (
    <div className="store-container pb-16">
      <PageHeader title="Categories">Catalogue categories. The number on each tile is the count of products.</PageHeader>
      <div className="pt-6">
        <CategoryGrid entries={entries} />
      </div>
    </div>
  );
}
