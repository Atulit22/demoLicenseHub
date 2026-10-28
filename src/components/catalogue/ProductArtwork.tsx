import Image from "next/image";
import { useId, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import type { ProductView } from "@/types/catalogue";

/**
 * Product artwork for the marketplace card: a small composed scene, not a logo on a gradient.
 * Each scene = background treatment + product-specific illustration + monogram mark + optional category tag.
 * Everything is original SVG drawn from the brand's colour language. It is not an official logo, so there is
 * nothing to license; to use real logos or key art, pass an authorised `product.image` (it replaces the
 * illustration, and the scene stays as the backdrop/fallback) and record it in docs/external-assets.md.
 */

export type Brand = "windows" | "office" | "adobe" | "autodesk" | "jetbrains" | "security" | "server" | "generic";

export function brandOf(p: Pick<ProductView, "publisher" | "category" | "name">): Brand {
  const name = p.name.toLowerCase();
  if (p.category.slug === "security" || /antivirus|security|mcafee|avast|norton|kaspersky/.test(name) && !/windows|office/.test(name)) return "security";
  if (p.publisher.slug === "adobe") return "adobe";
  if (p.publisher.slug === "autodesk") return "autodesk";
  if (p.publisher.slug === "jetbrains") return "jetbrains";
  if (/server/.test(name)) return "server";
  if (p.publisher.slug === "microsoft") return /office|365|word|excel|outlook/.test(name) && !/^windows/.test(name) ? "office" : "windows";
  if (p.category.slug === "windows" || p.category.slug === "operating-systems") return "windows";
  return "generic";
}

/** Two-letter application monogram, e.g. "Photoshop" -> Ps, "IntelliJ IDEA" -> IJ. */
const APP_MARKS: [RegExp, string, string, string][] = [
  // pattern, letters, tile colour, letter colour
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
  [/intellij/i, "IJ", "#000", "#fff"],
  [/webstorm/i, "WS", "#000", "#fff"],
  [/pycharm/i, "PC", "#000", "#fff"],
  [/rider/i, "RD", "#000", "#fff"],
  [/goland/i, "GO", "#000", "#fff"],
  [/clion/i, "CL", "#000", "#fff"],
  [/phpstorm/i, "PS", "#000", "#fff"],
  [/rubymine/i, "RM", "#000", "#fff"],
  [/rustrover/i, "RR", "#000", "#fff"],
  [/datagrip/i, "DG", "#000", "#fff"],
  [/all products/i, "JB", "#000", "#fff"],
];

function appMark(name: string, brand: Brand): { letters: string; tile: string; ink: string } {
  const hit = APP_MARKS.find(([re]) => re.test(name));
  if (hit) return { letters: hit[1], tile: hit[2], ink: hit[3] };
  const fallbackLetter = (name.replace(/^(microsoft|adobe|autodesk|jetbrains)\s+/i, "")[0] ?? "L").toUpperCase();
  return { letters: fallbackLetter, tile: brand === "adobe" ? "#3a0000" : "#10131a", ink: "#fff" };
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

interface SceneProps {
  id: string;
  name: string;
}

const W = 320;
const H = 200;

function Windows({ id }: SceneProps) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#061a3d" />
          <stop offset="0.6" stopColor="#0b3d91" />
          <stop offset="1" stopColor="#1e78e6" />
        </linearGradient>
        <radialGradient id={`${id}-bloom`} cx="0.72" cy="0.45" r="0.6">
          <stop offset="0" stopColor="#6cc0ff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#6cc0ff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-pane`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#bfe3ff" />
          <stop offset="1" stopColor="#4aa3ff" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      <rect width={W} height={H} fill={`url(#${id}-bloom)`} />
      {/* light-beam wedges, the Windows 11 wallpaper idea, done in flat geometry */}
      <path d="M170 0 L320 0 L320 120 Z" fill="#fff" opacity=".05" />
      <path d="M120 200 L320 40 L320 200 Z" fill="#fff" opacity=".05" />
      {/* desktop window */}
      <g transform="translate(150 38)">
        <rect width="132" height="96" rx="6" fill="#0a1d3f" opacity=".72" stroke="#9fd0ff" strokeOpacity=".35" />
        <rect width="132" height="16" rx="6" fill="#fff" opacity=".1" />
        <circle cx="10" cy="8" r="2.4" fill="#9fd0ff" />
        <circle cx="19" cy="8" r="2.4" fill="#9fd0ff" opacity=".6" />
        <rect x="12" y="28" width="52" height="5" rx="2.5" fill="#fff" opacity=".7" />
        <rect x="12" y="40" width="84" height="4" rx="2" fill="#fff" opacity=".3" />
        <rect x="12" y="50" width="70" height="4" rx="2" fill="#fff" opacity=".3" />
        <rect x="12" y="68" width="38" height="14" rx="3" fill="#4aa3ff" />
      </g>
      {/* panes */}
      <g transform="translate(44 62) skewY(-6)">
        {[0, 1].flatMap((r) => [0, 1].map((c) => <rect key={`${r}${c}`} x={c * 46} y={r * 46} width="42" height="42" rx="3" fill={`url(#${id}-pane)`} opacity={0.95 - (r + c) * 0.12} />))}
      </g>
    </>
  );
}

function Office({ id }: SceneProps) {
  const tiles: [string, string, number, number][] = [
    ["W", "#2b7cd3", 0, 0],
    ["X", "#1f9d62", 1, 0],
    ["P", "#e1572b", 0, 1],
    ["O", "#0f6cbd", 1, 1],
  ];
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#1b1220" />
          <stop offset="1" stopColor="#3b1a1a" />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="0.75" cy="0.4" r="0.55">
          <stop offset="0" stopColor="#ff7a3d" stopOpacity="0.4" />
          <stop offset="1" stopColor="#ff7a3d" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      <rect width={W} height={H} fill={`url(#${id}-glow)`} />
      {/* document sheet */}
      <g transform="translate(40 34) rotate(-6 60 70)">
        <rect width="120" height="148" rx="5" fill="#fff" opacity=".95" />
        <rect x="14" y="16" width="60" height="7" rx="3" fill="#2b7cd3" />
        {[36, 48, 60, 72].map((y) => <rect key={y} x="14" y={y} width={y % 24 === 0 ? 92 : 80} height="4" rx="2" fill="#cbd2dc" />)}
        <rect x="14" y="92" width="92" height="34" rx="3" fill="#e8f3ec" />
        {[0, 1, 2, 3].map((i) => <rect key={i} x={20 + i * 21} y={118 - [10, 18, 12, 22][i]} width="14" height={[10, 18, 12, 22][i]} fill="#1f9d62" />)}
      </g>
      {/* application tiles */}
      <g transform="translate(190 46)">
        {tiles.map(([l, c, x, y]) => (
          <g key={l} transform={`translate(${x * 56} ${y * 56})`}>
            <rect width="50" height="50" rx="9" fill={c} />
            <rect width="50" height="50" rx="9" fill="#fff" opacity=".08" />
            <text x="25" y="35" textAnchor="middle" fontSize="26" fontWeight="700" fill="#fff" fontFamily="var(--font-plex-sans), sans-serif">{l}</text>
          </g>
        ))}
      </g>
    </>
  );
}

function Adobe({ id, name }: SceneProps) {
  const m = appMark(name, "adobe");
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3a0505" />
          <stop offset="1" stopColor="#c4161c" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      {/* artboard frames */}
      <g fill="none" stroke="#fff" strokeOpacity=".16">
        <rect x="170" y="26" width="120" height="148" />
        <rect x="150" y="46" width="120" height="148" strokeOpacity=".1" />
        <circle cx="230" cy="100" r="46" />
        <path d="M170 100 H290 M230 26 V174" strokeDasharray="3 5" />
      </g>
      {[[170, 26], [290, 26], [170, 174], [290, 174]].map(([x, y]) => <rect key={`${x}${y}`} x={x - 3} y={y - 3} width="6" height="6" fill="#fff" />)}
      {/* app tile */}
      <g transform="translate(52 50)">
        <rect width="100" height="100" rx="18" fill={m.tile} stroke="#fff" strokeOpacity=".25" strokeWidth="1.5" />
        <text x="50" y="66" textAnchor="middle" fontSize={m.letters.length > 2 ? 40 : 52} fontWeight="600" fill={m.ink} fontFamily="var(--font-plex-sans), sans-serif">{m.letters}</text>
      </g>
    </>
  );
}

function Autodesk({ id, name }: SceneProps) {
  const m = appMark(name, "autodesk");
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#15171c" />
          <stop offset="1" stopColor="#07080a" />
        </linearGradient>
        <pattern id={`${id}-grid`} width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0 H0 V20" fill="none" stroke="#fff" strokeOpacity=".06" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      <rect width={W} height={H} fill={`url(#${id}-grid)`} />
      {/* isometric part, drawn as a wireframe */}
      <g transform="translate(222 100)" fill="none" stroke="#ff5a4f" strokeWidth="1.6" strokeLinejoin="round">
        <path d="M0 -62 L54 -31 V31 L0 62 L-54 31 V-31 Z" />
        <path d="M0 -62 V0 M0 0 L54 31 M0 0 L-54 31" strokeOpacity=".6" />
        <path d="M0 -28 L24 -14 V14 L0 28 L-24 14 V-14 Z" stroke="#fff" strokeOpacity=".55" />
      </g>
      {/* dimension line */}
      <g stroke="#fff" strokeOpacity=".45" fill="#fff" fontSize="9" fontFamily="var(--font-plex-mono), monospace">
        <path d="M40 168 H160 M40 163 V173 M160 163 V173" fill="none" />
        <text x="100" y="161" textAnchor="middle" stroke="none" opacity=".6">1200.00</text>
      </g>
      <g transform="translate(40 44)">
        <rect width="76" height="76" rx="12" fill={m.tile} stroke="#ff5a4f" strokeOpacity=".7" strokeWidth="1.5" />
        <text x="38" y="52" textAnchor="middle" fontSize={m.letters.length > 2 ? 28 : 40} fontWeight="600" fill={m.ink} fontFamily="var(--font-plex-sans), sans-serif">{m.letters}</text>
      </g>
    </>
  );
}

function JetBrains({ id, name }: SceneProps) {
  const m = appMark(name, "jetbrains");
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0d0d12" />
          <stop offset="1" stopColor="#1b1030" />
        </linearGradient>
        <linearGradient id={`${id}-tile`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#fe2857" />
          <stop offset="0.5" stopColor="#a23bdd" />
          <stop offset="1" stopColor="#ff9e1f" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      {/* code editor lines */}
      <g fontFamily="var(--font-plex-mono), monospace" fontSize="9" opacity=".75">
        {[
          [170, 40, 70, "#ff9e1f"], [182, 56, 96, "#a9b7c6"], [182, 72, 60, "#6aab73"], [182, 88, 110, "#a9b7c6"],
          [170, 104, 42, "#ff9e1f"], [182, 120, 84, "#6897bb"], [182, 136, 100, "#a9b7c6"], [170, 152, 30, "#ff9e1f"],
        ].map(([x, y, w, c], i) => <rect key={i} x={x as number} y={y as number} width={w as number} height="6" rx="3" fill={c as string} opacity=".7" />)}
      </g>
      <g transform="translate(48 50)">
        <rect width="100" height="100" fill={`url(#${id}-tile)`} />
        <rect x="9" y="9" width="82" height="82" fill={m.tile} />
        <text x="14" y="74" fontSize="34" fontWeight="700" fill={m.ink} fontFamily="var(--font-plex-sans), sans-serif">{m.letters}</text>
        <rect x="14" y="82" width="34" height="4" fill="#fff" />
      </g>
    </>
  );
}

function Security({ id }: SceneProps) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#04201f" />
          <stop offset="1" stopColor="#0b4f4a" />
        </linearGradient>
        <linearGradient id={`${id}-shield`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5eead4" />
          <stop offset="1" stopColor="#0d9488" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      <g fill="none" stroke="#5eead4" strokeOpacity=".14">
        {[40, 70, 100, 130].map((r) => <circle key={r} cx="215" cy="100" r={r} />)}
      </g>
      <path d="M215 100 L300 40 A130 130 0 0 1 345 100 Z" fill="#5eead4" opacity=".08" />
      <g transform="translate(215 100)">
        <path d="M0 -62 L46 -44 V8 C46 38 22 56 0 66 C-22 56 -46 38 -46 8 V-44 Z" fill={`url(#${id}-shield)`} />
        <path d="M0 -50 L36 -36 V6 C36 30 18 44 0 53 Z" fill="#fff" opacity=".12" />
        <path d="M-18 4 L-5 17 L20 -12" fill="none" stroke="#04201f" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <g fontFamily="var(--font-plex-mono), monospace" fontSize="9" fill="#5eead4" opacity=".7">
        <text x="30" y="60">SCAN · COMPLETE</text>
        <text x="30" y="76">0 THREATS</text>
        <rect x="30" y="92" width="76" height="4" rx="2" fill="#5eead4" opacity=".35" />
        <rect x="30" y="92" width="76" height="4" rx="2" fill="#5eead4" />
      </g>
    </>
  );
}

function Server({ id }: SceneProps) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0c1424" />
          <stop offset="1" stopColor="#1d3a6e" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      <g transform="translate(150 36)">
        {[0, 1, 2].map((i) => (
          <g key={i} transform={`translate(0 ${i * 44})`}>
            <rect width="140" height="36" rx="4" fill="#fff" opacity={0.1 + i * 0.03} stroke="#8fb8ff" strokeOpacity=".4" />
            <circle cx="16" cy="18" r="3.5" fill="#4ade80" />
            <rect x="30" y="14" width="60" height="8" rx="2" fill="#8fb8ff" opacity=".5" />
            <rect x="106" y="14" width="24" height="8" rx="2" fill="#fff" opacity=".25" />
          </g>
        ))}
      </g>
      <g transform="translate(44 66) skewY(-6)">
        {[0, 1].flatMap((r) => [0, 1].map((c) => <rect key={`${r}${c}`} x={c * 40} y={r * 40} width="36" height="36" rx="3" fill="#6aa7ff" opacity={0.95 - (r + c) * 0.15} />))}
      </g>
    </>
  );
}

function Generic({ id }: SceneProps) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#14161c" />
          <stop offset="1" stopColor="#2b3350" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#${id}-bg)`} />
      <g fill="none" stroke="#fff" strokeOpacity=".18">
        <rect x="120" y="36" width="150" height="110" rx="6" />
        <rect x="140" y="56" width="110" height="70" rx="3" />
      </g>
      <rect x="60" y="64" width="64" height="64" rx="10" fill="#3d5184" />
    </>
  );
}

const SCENES: Record<Brand, (p: SceneProps) => ReactNode> = {
  windows: Windows,
  office: Office,
  adobe: Adobe,
  autodesk: Autodesk,
  jetbrains: JetBrains,
  security: Security,
  server: Server,
  generic: Generic,
};

/** Fixed 8:5 artwork box. The scene is decorative: the card's text carries the product's name. */
export function ProductArtwork({ product, className }: { product: ProductView; className?: string }) {
  const id = `art${useId().replace(/:/g, "")}`;
  const brand = brandOf(product);
  const Scene = SCENES[brand];
  const tag = artworkTag(product);
  return (
    <div className={cx("relative isolate aspect-[8/5] overflow-hidden bg-dark-ink", className)} aria-hidden>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full transition-transform duration-500 ease-out group-hover/card:scale-[1.04] motion-reduce:transition-none">
        {Scene({ id, name: product.name })}
      </svg>
      {product.image && (
        <Image src={product.image.src} alt="" fill sizes="(min-width: 1280px) 340px, 80vw" className="object-contain p-6 transition-transform duration-500 ease-out group-hover/card:scale-[1.04]" />
      )}
      {/* bottom scrim keeps the body edge crisp against any scene */}
      <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/35 to-transparent" />
      {tag && <span className="absolute right-3 top-3 rounded-store-sm bg-black/55 px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-white backdrop-blur-[2px]">{tag}</span>}
    </div>
  );
}

/** Small monogram chip for the card body. */
export function BrandMark({ product, className }: { product: ProductView; className?: string }) {
  const brand = brandOf(product);
  const letters = product.publisher.name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const tone: Record<Brand, string> = {
    windows: "bg-[#1e78e6]",
    office: "bg-[#e1572b]",
    adobe: "bg-[#c4161c]",
    autodesk: "bg-[#2a2d34]",
    jetbrains: "bg-[#a23bdd]",
    security: "bg-[#0d9488]",
    server: "bg-[#2f5fb8]",
    generic: "bg-tb-channel",
  };
  return (
    <span className={cx("inline-flex size-7 items-center justify-center rounded-store-sm font-mono text-[11px] font-medium text-white", tone[brand], className)} aria-hidden>
      {letters}
    </span>
  );
}
