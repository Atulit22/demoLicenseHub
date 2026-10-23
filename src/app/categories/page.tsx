import { CategoryGrid } from "@/components/catalogue/CategoryGrid";
import { PageHeader } from "@/components/layout/PageHeader";
import { getCategoryEntries } from "@/lib/catalogue";

export const metadata = { title: "Categories" };

export default function CategoriesPage() {
  return (
    <div className="store-container pb-16">
      <PageHeader title="Categories">Catalogue categories. The number on each tile is the count of products.</PageHeader>
      <div className="pt-6">
        <CategoryGrid entries={getCategoryEntries()} />
      </div>
    </div>
  );
}
