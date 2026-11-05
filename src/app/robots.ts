import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { loadConfig } from "@/server/commerce/config";

// Crawlers may index the public catalogue; the administration application, the API, the account area and checkout
// are never indexed (the admin and token pages also send noindex / no-store headers, see next.config.ts).
// Read per request through loadConfig, like the rest of the server: `process.env.NEXT_PUBLIC_*` is inlined at build time.
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  const siteUrl = loadConfig(process.env).siteUrl?.replace(/\/$/, "");
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/api/", "/account", "/checkout", "/reset-password", "/verify-email"] },
    ...(siteUrl ? { sitemap: `${siteUrl}/sitemap.xml` } : {}),
  };
}
