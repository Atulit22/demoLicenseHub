// What crawlers may fetch (served as /robots.txt by src/app/robots.ts). Pure, so it is unit-tested.
//
// robots.txt is a request, not a control: well-behaved crawlers honour it, scrapers ignore it (docs/final-audit/05 S2). Enforcement against
// the ones that do not belongs at the edge (bot management). The AI-crawler rule is a BUSINESS POLICY (allow search engines, decide on AI
// training): it is off by default, so nothing changes until the owner chooses, and is switched on with ROBOTS_BLOCK_AI_CRAWLERS=true.

import type { MetadataRoute } from "next";

/** Paths that are never indexed: the administration application, the API, the account area, checkout and the one-time-token pages. */
export const PRIVATE_PATHS = ["/admin", "/api/", "/account", "/checkout", "/reset-password", "/verify-email"] as const;

/** User agents of crawlers that collect content to train or feed AI models. Search-engine crawlers (Googlebot, Bingbot) are NOT in this list. */
export const AI_CRAWLERS = ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "PerplexityBot", "Bytespider", "Amazonbot", "meta-externalagent"] as const;

export function robotsRules(opts: { siteUrl: string | null; blockAiCrawlers: boolean }): MetadataRoute.Robots {
  const base: MetadataRoute.Robots["rules"] = [{ userAgent: "*", allow: "/", disallow: [...PRIVATE_PATHS] }];
  const rules = opts.blockAiCrawlers ? [...base, { userAgent: [...AI_CRAWLERS], disallow: "/" }] : base;
  return { rules, ...(opts.siteUrl ? { sitemap: `${opts.siteUrl.replace(/\/$/, "")}/sitemap.xml` } : {}) };
}
