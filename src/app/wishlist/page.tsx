import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { WishlistView } from "@/components/wishlist/WishlistView";
import { getAllProducts } from "@/lib/catalogue";

export const metadata = { title: "Saved products" };

// Static shell: the saved slugs live in the browser, so the client view joins them to this catalogue.
export default function WishlistPage() {
  return (
    <div className="store-container pb-16">
      <nav aria-label="Breadcrumb" className="pt-6 text-sm text-fg-muted">
        <ol className="flex flex-wrap items-center gap-1">
          <li><Link href="/" className="hover:text-fg hover:underline">Home</Link></li>
          <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
          <li aria-current="page" className="text-fg">Saved products</li>
        </ol>
      </nav>
      <PageHeader title="Saved products">
        Software you have saved to compare or buy later. Saved products are kept in this browser only; there is no account in this demo.
      </PageHeader>
      <div className="space-y-5 pt-5">
        <WishlistView products={getAllProducts()} />
      </div>
    </div>
  );
}
