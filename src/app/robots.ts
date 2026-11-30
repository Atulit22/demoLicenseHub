import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { robotsRules } from "@/lib/robotsRules";
import { loadConfig } from "@/server/commerce/config";

// Crawlers may index the public catalogue; the administration application, the API, the account area and checkout
// are never indexed (the admin and token pages also send noindex / no-store headers, see next.config.ts).
// Read per request through loadConfig, like the rest of the server: `process.env.NEXT_PUBLIC_*` is inlined at build time.
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  // ROBOTS_BLOCK_AI_CRAWLERS=true also disallows the known AI-training crawlers (a business policy, off by default; src/lib/robotsRules.ts).
  return robotsRules({ siteUrl: loadConfig(process.env).siteUrl, blockAiCrawlers: process.env.ROBOTS_BLOCK_AI_CRAWLERS === "true" });
}
