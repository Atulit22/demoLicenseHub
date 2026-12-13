import type { ProductView } from "@/types/catalogue";

/**
 * Packaging spec for a product's 3D box, derived purely from the product's own catalogue fields (publisher,
 * category, name, edition, licence). Nothing is stored or hard-coded per product: a new catalogue product gets its
 * box automatically, and an authorised `product.image` (already resolved by lib/catalogue/views.ts) is printed on
 * the front face in place of the glyph. No official publisher logos are drawn; see docs/external-assets.md.
 */

export type BoxBrand = "windows" | "office" | "adobe" | "autodesk" | "jetbrains" | "security" | "server" | "generic";
export type BoxGlyph = "panes" | "office" | "app" | "shield" | "server" | "grid" | "code" | "cloud" | "palette" | "gear" | "bars" | "book";

export interface BoxSpec {
  brand: BoxBrand;
  glyph: BoxGlyph;
  /** Front-face gradient, top-left to bottom-right. */
  from: string;
  to: string;
  /** Accent for rules, ribbon and glyph highlights. */
  accent: string;
  /** Application monogram tile (Ps, Ai, IJ ...) for glyph "app". */
  app: { letters: string; tile: string; ink: string } | null;
  publisher: string;
  /** Product name as laid out on the front face. */
  titleLines: string[];
  titleSize: number;
  /** Edition, kind or licence line shown in the ribbon; null when the catalogue states none. */
  ribbon: string | null;
}

type Basics = Pick<ProductView, "publisher" | "category" | "name">;

export function boxBrandOf(p: Basics): BoxBrand {
  const name = p.name.toLowerCase();
  if (p.category.slug === "security" || (/antivirus|security|mcafee|avast|norton|kaspersky/.test(name) && !/windows|office/.test(name))) return "security";
  if (p.publisher.slug === "adobe") return "adobe";
  if (p.publisher.slug === "autodesk") return "autodesk";
  if (p.publisher.slug === "jetbrains") return "jetbrains";
  if (/server/.test(name)) return "server";
  if (p.publisher.slug === "microsoft") return /office|365|word|excel|outlook/.test(name) && !/^windows/.test(name) ? "office" : "windows";
  if (p.category.slug === "windows" || p.category.slug === "operating-systems") return "windows";
  return "generic";
}

// pattern, letters, tile colour, letter colour
const APPS: [RegExp, string, string, string][] = [
  [/photoshop/i, "Ps", "#001e36", "#31a8ff"],
  [/lightroom/i, "Lr", "#001e36", "#31a8ff"],
  [/illustrator/i, "Ai", "#330000", "#ff9a00"],
  [/indesign/i, "Id", "#49021f", "#ff3366"],
  [/premiere/i, "Pr", "#00005b", "#9999ff"],
  [/after effects/i, "Ae", "#00005b", "#9999ff"],
  [/acrobat/i, "Ac", "#3a0000", "#ff4d4d"],
  [/creative cloud/i, "Cc", "#3a0000", "#ff4d4d"],
  [/autocad lt/i, "LT", "#1a1a1a", "#ff5a4f"],
  [/autocad/i, "A", "#1a1a1a", "#ff5a4f"],
  [/revit/i, "R", "#0a2540", "#4db3f0"],
  [/inventor/i, "I", "#2a1a05", "#ffb454"],
  [/fusion/i, "F", "#2a1a05", "#ff9a3d"],
  [/maya/i, "M", "#06303a", "#49d6c3"],
  [/3ds max/i, "3ds", "#06303a", "#49d6c3"],
  [/architecture, engineering/i, "AEC", "#1a1a1a", "#ff5a4f"],
  [/intellij/i, "IJ", "#000000", "#ffffff"],
  [/webstorm/i, "WS", "#000000", "#ffffff"],
  [/pycharm/i, "PC", "#000000", "#ffffff"],
  [/rider/i, "RD", "#000000", "#ffffff"],
  [/goland/i, "GO", "#000000", "#ffffff"],
  [/clion/i, "CL", "#000000", "#ffffff"],
  [/phpstorm/i, "PS", "#000000", "#ffffff"],
  [/rubymine/i, "RM", "#000000", "#ffffff"],
  [/rustrover/i, "RR", "#000000", "#ffffff"],
  [/datagrip/i, "DG", "#000000", "#ffffff"],
  [/all products/i, "JB", "#000000", "#ffffff"],
];

function appOf(p: Pick<ProductView, "name" | "publisher">): NonNullable<BoxSpec["app"]> {
  const hit = APPS.find(([re]) => re.test(p.name));
  if (hit) return { letters: hit[1], tile: hit[2], ink: hit[3] };
  return { letters: (printedName(p)[0] ?? "L").toUpperCase(), tile: "#10131a", ink: "#ffffff" };
}

/** Linear mix of two #rrggbb colours; t=0 gives a, t=1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const parse = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [parse(a), parse(b)];
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

const CATEGORY: Record<string, { from: string; to: string; glyph: BoxGlyph }> = {
  productivity: { from: "#16a394", to: "#0b4f55", glyph: "grid" },
  "developer-tools": { from: "#5b6b86", to: "#1a2030", glyph: "code" },
  "backup-storage": { from: "#27a8e8", to: "#0a3f73", glyph: "cloud" },
  "design-creative": { from: "#c0348a", to: "#4a1560", glyph: "palette" },
  "design-engineering": { from: "#2a8fa8", to: "#0c3447", glyph: "gear" },
  utilities: { from: "#d97a00", to: "#7a2f1c", glyph: "gear" },
  business: { from: "#2fb06a", to: "#0f5333", glyph: "bars" },
  education: { from: "#e8742f", to: "#8a2c1a", glyph: "book" },
};
const FALLBACK = { from: "#4a63a3", to: "#1a2548", glyph: "grid" as BoxGlyph };

/**
 * Wraps a product name onto at most `maxLines` lines of about `width` characters and picks a font size that fits
 * the face (a viewBox 300 wide with 24 margins). Long names end in an ellipsis rather than overflowing.
 */
export function layoutTitle(title: string, maxLines = 4, width = 15): { lines: string[]; size: number } {
  const words = title.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur && (cur + " " + w).length > width) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? cur + " " + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S{0,2}$/, "") + "…";
  }
  const longest = Math.max(1, ...lines.map((l) => l.length));
  // About 0.56em per character; usable width 252.
  const size = Math.max(18, Math.min(34, Math.floor(252 / (longest * 0.56))));
  return { lines, size };
}

/** The product name as printed: without the publisher prefix (the publisher is printed separately above it). */
export function printedName(p: Pick<ProductView, "name" | "publisher">): string {
  const prefix = p.publisher.name.toLowerCase() + " ";
  if (p.name.toLowerCase().startsWith(prefix) && p.name.length - prefix.length >= 4) return p.name.slice(prefix.length);
  return p.name;
}

export function boxSpecFor(p: Pick<ProductView, "publisher" | "category" | "name" | "edition" | "kind" | "licenceType">): BoxSpec {
  const brand = boxBrandOf(p);
  const { lines, size } = layoutTitle(printedName(p));
  const ribbon =
    p.edition ?? (p.kind === "bundle" ? "Bundle" : p.kind === "upgrade" ? "Upgrade" : p.licenceType === "subscription" ? "Subscription" : p.licenceType === "perpetual" ? "Lifetime licence" : null);
  const base = { brand, publisher: p.publisher.name, titleLines: lines, titleSize: size, ribbon, app: null as BoxSpec["app"] };

  switch (brand) {
    case "windows":
      return { ...base, glyph: "panes", from: "#0a3a8f", to: "#0b1f4d", accent: "#6cc0ff" };
    case "office":
      return { ...base, glyph: "office", from: "#d4491c", to: "#5a1c14", accent: "#ffb08a" };
    case "server":
      return { ...base, glyph: "server", from: "#2f5fb8", to: "#0c1a38", accent: "#8fb8ff" };
    case "security":
      return { ...base, glyph: "shield", from: "#0d9488", to: "#04201f", accent: "#5eead4" };
    case "adobe": {
      const app = appOf(p);
      return { ...base, glyph: "app", app, from: mix(app.tile, app.ink, 0.42), to: mix(app.tile, "#000000", 0.35), accent: app.ink };
    }
    case "autodesk":
      return { ...base, glyph: "app", app: appOf(p), from: "#2b2f38", to: "#07080a", accent: "#ff5a4f" };
    case "jetbrains":
      return { ...base, glyph: "app", app: appOf(p), from: "#3b1a66", to: "#0d0d12", accent: "#ff9e1f" };
    default: {
      const c = CATEGORY[p.category.slug] ?? FALLBACK;
      return { ...base, glyph: c.glyph, from: c.from, to: c.to, accent: mix(c.from, "#ffffff", 0.6) };
    }
  }
}

/** Categories shown with the original flat 2D artwork instead of a 3D box (Windows OS, Productivity and the Test Category). */
const FLAT_CATEGORIES = new Set(["windows", "operating-systems", "productivity", "test-category"]);

export function usesFlatArtwork(p: Pick<ProductView, "category">): boolean {
  return FLAT_CATEGORIES.has(p.category.slug);
}

/** The product fields the printed artwork reads. Client components receive exactly these (not the whole product) so the page's data payload stays small. */
export type ArtProduct = Pick<ProductView, "name" | "edition" | "publisher" | "category" | "kind" | "licenceType" | "priceCents" | "listPriceCents" | "image">;

export function artFields(p: ArtProduct): ArtProduct {
  return { name: p.name, edition: p.edition, publisher: { slug: p.publisher.slug, name: p.publisher.name }, category: { slug: p.category.slug, name: p.category.name }, kind: p.kind, licenceType: p.licenceType, priceCents: p.priceCents, listPriceCents: p.listPriceCents, image: p.image };
}

/** Short label for the tag in the artwork's corner. Only facts the catalogue states. */
export function artworkTag(p: Pick<ProductView, "kind" | "licenceType" | "priceCents" | "listPriceCents">): string | null {
  if (p.kind === "bundle") return "Bundle";
  if (p.kind === "upgrade") return "Upgrade";
  if (p.licenceType === "subscription") return "Subscription";
  if (p.licenceType === "perpetual") return "Lifetime";
  if (p.licenceType === "second-hand") return "Pre-owned";
  return null;
}
