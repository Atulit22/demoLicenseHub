import type { ParsedSource, RawRecord } from "../types.ts";
import { decodeEntities } from "../util.ts";

const isObj = (v: unknown): v is RawRecord => typeof v === "object" && v !== null && !Array.isArray(v);
const isProduct = (o: RawRecord) =>
  [o["@type"]].flat().some((t) => typeof t === "string" && /^(Product|ProductGroup|SoftwareApplication)$/i.test(t));

/** schema.org Product nodes, wherever they sit (@graph, ItemList, arrays). */
function collectProducts(node: unknown, found: RawRecord[]): void {
  if (Array.isArray(node)) node.forEach((n) => collectProducts(n, found));
  else if (isObj(node)) {
    if (isProduct(node)) found.push(node);
    else Object.values(node).forEach((v) => collectProducts(v, found));
  }
}

function metaTags(html: string): Record<string, string> {
  const meta: Record<string, string> = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const val = /content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i.exec(tag);
    if (key && val) meta[key.toLowerCase()] ??= decodeEntities(val[1] ?? val[2]);
  }
  const canonical = /<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i.exec(html)?.[0];
  const href = canonical && /href\s*=\s*["']([^"']+)["']/i.exec(canonical)?.[1];
  if (href) meta["canonical"] = href;
  return meta;
}

/**
 * Saved product page. Prefers JSON-LD Product data; falls back to Open Graph / product meta
 * tags. Only values actually present in the page are used.
 */
export function parseHtml(html: string, file: string): ParsedSource {
  const out: ParsedSource = { records: [], issues: [] };
  const meta = metaTags(html);
  const pageUrl = meta["canonical"] ?? meta["og:url"];
  const found: RawRecord[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    try {
      collectProducts(JSON.parse(m[1].trim()), found);
    } catch (e) {
      out.issues.push({ location: file, message: `invalid JSON-LD block: ${(e as Error).message}` });
    }
  }
  if (found.length) {
    found.forEach((record, i) => out.records.push({ record, location: `${file}#jsonld ${i}`, pageUrl }));
    return out;
  }
  if (meta["og:title"]) {
    const record: RawRecord = {
      name: meta["og:title"],
      description: meta["og:description"] ?? meta["description"],
      image: meta["og:image"],
      url: pageUrl,
      price: meta["product:price:amount"] ?? meta["og:price:amount"],
      currency: meta["product:price:currency"] ?? meta["og:price:currency"],
      brand: meta["product:brand"],
      availability: meta["product:availability"] ?? meta["og:availability"],
    };
    for (const k of Object.keys(record)) if (record[k] === undefined) delete record[k];
    out.records.push({ record, location: `${file}#meta`, pageUrl });
    return out;
  }
  out.issues.push({ location: file, message: "no JSON-LD Product data or Open Graph tags found" });
  return out;
}
