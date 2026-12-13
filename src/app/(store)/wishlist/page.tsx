import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { WishlistView } from "@/components/wishlist/WishlistView";

export const metadata = { title: "Saved products", robots: { index: false, follow: false } };

// Static shell: the saved ids live in the browser, and the client view resolves them through the lookup endpoint.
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
        Software you have saved to compare or buy later. Saved products are kept on this device only. They are not linked to an account, so they will not appear when you sign in on another device.
      </PageHeader>
      <div className="space-y-5 pt-5">
        <WishlistView />
      </div>
    </div>
  );
}
