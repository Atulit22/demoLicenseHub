import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Serif } from "next/font/google";
import { site } from "@/lib/site";
import "./globals.css";

// IBM Plex (SIL Open Font License 1.1), self-hosted by next/font. Sans for everything,
// mono only for small technical labels. Swap the fonts here and in the --font-* tokens to rebrand.
const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});
// Serif only for editorial statements (hero, section titles, the closing statement); never for commerce UI.
const plexSerif = IBM_Plex_Serif({
  variable: "--font-plex-serif",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600"],
  display: "swap",
  preload: false, // not needed for first paint: only the Sans files are preloaded (audit U18)
});
const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
  preload: false,
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();

export const metadata: Metadata = {
  ...(siteUrl && URL.canParse(siteUrl) ? { metadataBase: new URL(siteUrl) } : {}),
  title: { default: `${site.name} · ${site.tagline}`, template: `%s · ${site.name}` },
  description: `${site.tagline} ${site.description}`,
  // Share-card defaults for every page; a page that has better values overrides them. "./" makes each route's canonical its own URL (query string
  // dropped), so a page that sets nothing is still self-canonical; filtered listings and products set their own (lib/seo.ts listingSeo).
  alternates: { canonical: "./" },
  openGraph: { type: "website", siteName: site.name, locale: "en_GB", title: `${site.name} · ${site.tagline}`, description: `${site.tagline} ${site.description}` },
  twitter: { card: "summary" },
};

// The document shell only. The storefront's header, footer and providers live in (store)/layout.tsx and the
// administration application has its own shell in admin/(console)/layout.tsx, so neither inherits the other's chrome.
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-GB" className={`${plexSans.variable} ${plexMono.variable} ${plexSerif.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-bg font-sans text-fg">{children}</body>
    </html>
  );
}
