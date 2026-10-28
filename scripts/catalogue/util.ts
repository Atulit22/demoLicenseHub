import { createHash } from "node:crypto";

export const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96)
    .replace(/-+$/g, "");
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const shortHash = (s: string, len = 12) => createHash("sha1").update(s).digest("hex").slice(0, len);

export const isEmpty = (v: unknown) =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

export function asString(v: unknown): string | null {
  if (isEmpty(v)) return null;
  if (Array.isArray(v)) return asString(v[0]);
  if (typeof v === "object") return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s || null;
}

/** Keeps line breaks (descriptions); collapses only spaces within lines. */
export function asText(v: unknown): string | null {
  if (isEmpty(v)) return null;
  if (Array.isArray(v)) return asText(v.join("\n"));
  if (typeof v === "object") return null;
  const s = String(v).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  return s || null;
}

/** Arrays pass through; strings split on newlines, "|" and bullets. */
export function asList(v: unknown, splitter: RegExp = /\r?\n|\||•/): string[] {
  if (isEmpty(v)) return [];
  const parts = Array.isArray(v) ? v.flatMap((x) => (typeof x === "object" && x !== null ? [] : [String(x)])) : String(v).split(splitter);
  return parts.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

export function asBool(v: unknown): boolean {
  return typeof v === "boolean" ? v : /^(1|true|yes|y)$/i.test(String(v ?? "").trim());
}

export function stripHtml(s: string): string {
  return decodeEntities(s.replace(/<(br|\/p|\/li|\/div|\/h\d)\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const CURRENCY_SYMBOLS: [RegExp, string][] = [
  [/€|\bEUR\b/i, "EUR"],
  [/£|\bGBP\b/i, "GBP"],
  [/\$|\bUSD\b/i, "USD"],
  [/\bCHF\b/i, "CHF"],
];

export interface ParsedPrice {
  cents: number | null;
  currency: string | null; // as displayed in the value, if any
}

/**
 * Parses "24.99", "€24,99", "1.299,00", "1,299.00", "24.99 EUR" or a number (major units) to
 * integer cents. A single separator followed by exactly three digits is read as a thousands
 * separator ("1,299" = 1299); otherwise it is the decimal mark. Returns null cents if unparseable.
 */
export function parsePrice(input: unknown): ParsedPrice {
  if (isEmpty(input)) return { cents: null, currency: null };
  if (typeof input === "number") {
    return { cents: Number.isFinite(input) && input >= 0 ? Math.round(input * 100) : null, currency: null };
  }
  const raw = String(input);
  const currency = CURRENCY_SYMBOLS.find(([re]) => re.test(raw))?.[1] ?? null;
  const num = raw.replace(/[^\d.,-]/g, "");
  if (!/\d/.test(num) || num.includes("-")) return { cents: null, currency };
  const lastDot = num.lastIndexOf(".");
  const lastComma = num.lastIndexOf(",");
  let intPart: string;
  let frac = "";
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = Math.max(lastDot, lastComma);
    intPart = num.slice(0, dec).replace(/[.,]/g, "");
    frac = num.slice(dec + 1);
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const parts = num.split(sep);
    const last = parts[parts.length - 1];
    if (parts.length > 2 || (last.length === 3 && parts[0].length <= 3 && parts[0] !== "0" && parts[0] !== "")) {
      intPart = parts.join(""); // thousands separators
    } else {
      intPart = parts.slice(0, -1).join("");
      frac = last;
    }
  } else {
    intPart = num;
  }
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(frac)) return { cents: null, currency };
  const cents = Number(intPart || "0") * 100 + Math.round(Number(`0.${frac || "0"}`) * 100);
  return { cents: Number.isSafeInteger(cents) ? cents : null, currency };
}

export function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
