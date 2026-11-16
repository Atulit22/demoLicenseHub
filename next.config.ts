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
  // Do not advertise the framework in every response (no functional use; it only helps someone choosing exploits).
  poweredByHeader: false,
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
