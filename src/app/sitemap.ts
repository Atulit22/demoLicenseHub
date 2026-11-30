import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { getPublisherEntries, getStaticProductSlugs } from "@/lib/catalogue";
import { loadConfig } from "@/server/commerce/config";

// Every public page and every visible product and publisher. Built per request (connection()) so `next build` never
// needs the database; the catalogue reads underneath are cached and expire when an administrator changes the catalogue.
const MAX_PRODUCTS = 5000;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const base = (loadConfig(process.env).siteUrl ?? "http://localhost:3000").replace(/\/$/, "");
  const [slugs, publishers] = await Promise.all([getStaticProductSlugs(MAX_PRODUCTS), getPublisherEntries()]);
  const pages = ["", "/products", "/categories", "/publishers", "/help", "/terms", "/privacy", "/refunds"];
  return [
    ...pages.map((p) => ({ url: `${base}${p}` })),
    ...slugs.map((s) => ({ url: `${base}/products/${encodeURIComponent(s)}` })),
    ...publishers.map((p) => ({ url: `${base}/publishers/${encodeURIComponent(p.slug)}` })),
  ];
}
