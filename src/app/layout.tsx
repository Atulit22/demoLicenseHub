import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { Suspense } from "react";
import { BasketDrawer } from "@/components/basket/BasketDrawer";
import { BasketProvider } from "@/components/basket/BasketProvider";
import { DemoStrip } from "@/components/layout/DemoStrip";
import { NavigationTracker } from "@/components/layout/NavigationTracker";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { CompareNotice } from "@/components/compare/CompareCount";
import { CompareProvider } from "@/components/compare/CompareProvider";
import { WishlistProvider } from "@/components/wishlist/WishlistProvider";
import { getBasketProducts, getProductSlugs } from "@/lib/catalogue";
import { site } from "@/lib/site";
import "./globals.css";

// IBM Plex (SIL Open Font License 1.1), self-hosted by next/font. Sans for everything,
// mono only for the demo strip. Swap the fonts here and in the --font-* tokens to rebrand.
const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});
const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: `${site.name} · ${site.tagline}`, template: `%s · ${site.name}` },
  description: `${site.tagline}. ${site.footerLine}`,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-bg font-sans text-fg">
        <BasketProvider products={getBasketProducts()}>
          <WishlistProvider productIds={getProductSlugs()}>
          <CompareProvider productIds={getProductSlugs()}>
          <a href="#main" className="sr-only z-50 bg-fg px-4 py-2 text-sm text-bg focus:not-sr-only focus:absolute focus:left-4 focus:top-4">
            Skip to main content
          </a>
          <Suspense fallback={null}>
            <NavigationTracker />
          </Suspense>
          <DemoStrip />
          <SiteHeader />
          <main id="main" className="flex-1">{children}</main>
          <SiteFooter />
          <BasketDrawer />
          <CompareNotice />
          </CompareProvider>
          </WishlistProvider>
        </BasketProvider>
      </body>
    </html>
  );
}
