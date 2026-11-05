import type { NextConfig } from "next";

// Pin the workspace root to this project: the parent folder contains another lockfile,
// which makes Next guess the wrong root and warn on every build.
const root = process.cwd();

/**
 * Response headers for every route. Content-Security-Policy is deliberately not set yet: Next's inline bootstrap
 * scripts need a per-request nonce, which is a separate piece of work (docs/AUTHENTICATION.md, "Security headers").
 * The pages that receive a one-time token in their URL are never cached and never send a Referer.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];
/** The administration application and its API: never cached by a browser or proxy, never indexed. */
const adminHeaders = [
  { key: "Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];
const tokenPageHeaders = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cache-Control", value: "no-store" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/admin/:path*", headers: adminHeaders },
      { source: "/api/admin/:path*", headers: adminHeaders },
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
