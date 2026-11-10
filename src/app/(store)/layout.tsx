import { Suspense, type ReactNode } from "react";
import { AuthProvider } from "@/components/auth/AuthProvider";
import { BasketDrawer } from "@/components/basket/BasketDrawer";
import { BasketProvider } from "@/components/basket/BasketProvider";
import { UtilityBar } from "@/components/layout/UtilityBar";
import { NavigationTracker } from "@/components/layout/NavigationTracker";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { SiteHeader, SiteHeaderFallback } from "@/components/layout/SiteHeader";
import { CompareNotice } from "@/components/compare/CompareCount";
import { CompareProvider } from "@/components/compare/CompareProvider";
import { WishlistProvider } from "@/components/wishlist/WishlistProvider";
import { getSellerDetails } from "@/lib/seller";

/** The footer with the seller's details from Admin > Settings (streamed; the shell renders without them). */
async function StoreFooter() {
  return <SiteFooter seller={await getSellerDetails()} />;
}

// The storefront: customer providers and the public header and footer. Every customer-facing page lives in this
// route group (the group name is not part of any URL).
export default function StoreLayout({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <BasketProvider>
        <WishlistProvider>
          <CompareProvider>
            <div data-theme="dark" className="flex flex-1 flex-col bg-bg text-fg">
            <a href="#main" className="sr-only z-50 bg-fg px-4 py-2 text-sm text-bg focus:not-sr-only focus:absolute focus:left-4 focus:top-4">
              Skip to main content
            </a>
            <Suspense fallback={null}>
              <NavigationTracker />
            </Suspense>
            <UtilityBar />
            <Suspense fallback={<SiteHeaderFallback />}>
              <SiteHeader />
            </Suspense>
            <main id="main" className="flex-1">{children}</main>
            <Suspense fallback={<SiteFooter />}>
              <StoreFooter />
            </Suspense>
            <BasketDrawer />
            <CompareNotice />
            </div>
          </CompareProvider>
        </WishlistProvider>
      </BasketProvider>
    </AuthProvider>
  );
}
