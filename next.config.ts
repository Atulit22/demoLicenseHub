import type { NextConfig } from "next";
import { cspHeaderValue, REPORTING_ENDPOINTS } from "./src/server/security/csp";

// Pin the workspace root to this project: the parent folder contains another lockfile,
// which makes Next guess the wrong root and warn on every build.
const root = process.cwd();

/**
 * Response headers for every route. Content-Security-Policy is sent in REPORT-ONLY mode (src/server/security/csp.ts): browsers
 * report what it would block to /api/csp-report and enforce nothing yet. Switching it to enforcing is a separate, deliberate step
 * once staging shows no unexpected reports (docs/SECURITY-AUDIT.md). The development server gets eval/websocket allowances for
 * hot reload. The pages that receive a one-time token in their URL are never cached and never send a Referer.
 */
const securityHeaders = [
  { key: "Content-Security-Policy-Report-Only", value: cspHeaderValue({ dev: process.env.NODE_ENV !== "production" }) },
  { key: "Reporting-Endpoints", value: REPORTING_ENDPOINTS },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Isolates this site's browsing context from pages that open it; "allow-popups" keeps a payment provider's popup (PayPal) able to return to the opener.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];
/** The administration application and its API: never cached by a browser or proxy, never indexed. */
const adminHeaders = [
  { key: "Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];
/** Pages that belong to one visitor or carry no search value: a crawler that does reach them must not index them (X-Robots-Tag also covers non-HTML). */
const privateHeaders = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
const PRIVATE_PATHS = ["/login", "/register", "/forgot-password", "/reset-password", "/verify-email", "/account/:path*", "/checkout/:path*", "/checkout", "/wishlist", "/compare", "/api/:path*", "/dev/:path*"];
const tokenPageHeaders = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cache-Control", value: "no-store" },
];

const nextConfig: NextConfig = {
  // Do not advertise the framework in every response (no functional use; it only helps someone choosing exploits).
  poweredByHeader: false,
  // Metadata (title, description, canonical, robots, Open Graph) is streamed into <body> for ordinary visitors and sent in <head> only for the crawlers on
  // Next's built-in list. That list leaves out Googlebot, whose first, non-rendered pass would then miss a canonical or noindex. Googlebot is added here
  // (the rest is Next's own list, copied from next/dist/shared/lib/router/utils/html-bots.js). Forcing head metadata for EVERY visitor was measured and
  // rejected: it made the home page's Lighthouse Speed Index 8.4 s against 1.3 s (LICENSEHUB_SEO_AUDIT.md).
  htmlLimitedBots: /Googlebot|[\w-]+-Google|Google-[\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight/i,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The checkout page may load PayPal's JavaScript SDK: the same policy plus PayPal's origins, on this page only (security/csp.ts).
      { source: "/checkout", headers: [{ key: "Content-Security-Policy-Report-Only", value: cspHeaderValue({ dev: process.env.NODE_ENV !== "production", paypal: true }) }] },
      { source: "/admin/:path*", headers: adminHeaders },
      { source: "/api/admin/:path*", headers: adminHeaders },
      ...PRIVATE_PATHS.map((source) => ({ source, headers: privateHeaders })),
      { source: "/reset-password", headers: tokenPageHeaders },
      { source: "/verify-email", headers: tokenPageHeaders },
      { source: "/admin/reset-password", headers: tokenPageHeaders },
      { source: "/admin/accept-invite", headers: tokenPageHeaders },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    root,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
