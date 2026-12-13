"use client";

import { useId, type ReactNode } from "react";
import { LicenseHubMark } from "@/components/brand/LicenseHubMark";
import { boxSpecFor, type BoxSpec } from "@/lib/catalogue/boxArt";
import { cx } from "@/lib/cx";
import type { ProductView } from "@/types/catalogue";

/**
 * A 3D software box for one catalogue product: front face, visible spine and top face in real CSS 3D (perspective
 * plus preserve-3d), so every face, including the printed artwork, shares one perspective. The front face is a
 * single SVG: gradient, glyph, publisher, product name, edition ribbon and the Tresbizz logo at its top-right
 * corner are all painted on that surface, not layered over it as HTML. What is printed comes from the product
 * itself (see lib/catalogue/boxArt.ts); an authorised `product.image` replaces the glyph.
 *
 * Sizing: the component fills the width it is given (it is its own size container), and depth, offsets and shadows
 * are all in container units, so it scales cleanly from a 120px tile to a feature card. It is decorative
 * (aria-hidden): the surrounding card carries the product name as text.
 *
 * Hover lift/turn is driven by the enclosing card's named group (`card` for marketplace cards, `tile` for showcase
 * tiles), which is why both variants are spelled out in full.
 */

export type BoxProduct = Pick<ProductView, "publisher" | "category" | "name" | "edition" | "kind" | "licenceType" | "image">;

const FW = 300;
const FH = 400;
const D = 14; // box depth, in cqw of the component width
const TURN = "rotateX(-5deg) rotateY(30deg)";

export function ProductBox3D({ product, className, hover = "card" }: { product: BoxProduct; className?: string; hover?: "card" | "tile" | "none" }) {
  const uid = useId().replace(/:/g, "");
  const spec = boxSpecFor(product);
  const lift =
    hover === "card"
      ? "group-hover/card:[transform:rotateX(-6deg)_rotateY(22deg)_translateY(-1.5cqw)]"
      : hover === "tile"
        ? "group-hover/tile:[transform:rotateX(-6deg)_rotateY(22deg)_translateY(-1.5cqw)]"
        : "";

  return (
    <div className={cx("relative mx-auto aspect-[1/1.2] w-full [container-type:inline-size]", className)} aria-hidden>
      {/* floor shadow, not part of the 3D box */}
      <div className="absolute inset-x-[6%] bottom-[2%] h-[9%] rounded-[50%] bg-black/55 blur-[1.6cqw]" />
      <div className="absolute left-[8%] top-[4%] w-[84%] [perspective:140cqw]">
        <div
          className={cx("relative aspect-[3/4] w-full transition-transform duration-300 ease-out [transform-style:preserve-3d] motion-reduce:transition-none", lift)}
          style={{ transform: TURN }}
        >
          {/* front face */}
          <div className="absolute inset-0 overflow-hidden" style={{ transform: `translateZ(${D / 2}cqw)` }}>
            <FrontFace spec={spec} image={product.image} uid={uid} />
          </div>
          {/* spine (left side) */}
          <div className="absolute left-0 top-0 h-full overflow-hidden" style={{ width: `${D}cqw`, transform: `translateX(-${D / 2}cqw) rotateY(-90deg)` }}>
            <SpineFace spec={spec} uid={uid} />
          </div>
          {/* top */}
          <div
            className="absolute left-0 top-0 w-full"
            style={{ height: `${D}cqw`, transform: `translateY(-${D / 2}cqw) rotateX(90deg)`, background: `linear-gradient(90deg, ${spec.from}, ${spec.to})` }}
          >
            <div className="size-full bg-white/35" />
          </div>
          {/* right edge, hidden at rest but keeps the box solid while it turns */}
          <div
            className="absolute right-0 top-0 h-full"
            style={{ width: `${D}cqw`, transform: `translateX(${D / 2}cqw) rotateY(90deg)`, background: spec.to }}
          />
        </div>
      </div>
    </div>
  );
}

function FrontFace({ spec, image, uid }: { spec: BoxSpec; image: BoxProduct["image"]; uid: string }) {
  const bg = `${uid}-bg`;
  const sheen = `${uid}-sheen`;
  const edge = `${uid}-edge`;
  const n = spec.titleLines.length;
  const size = n >= 3 ? Math.min(spec.titleSize, 26) : spec.titleSize;
  const lh = size * 1.12;
  const firstBaseline = 334 - (n - 1) * lh;
  const publisher = spec.publisher.length > 16 ? spec.publisher.slice(0, 15) + "…" : spec.publisher;
  return (
    <svg viewBox={`0 0 ${FW} ${FH}`} className="block size-full" preserveAspectRatio="none">
      <defs>
        <linearGradient id={bg} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={spec.from} />
          <stop offset="1" stopColor={spec.to} />
        </linearGradient>
        <linearGradient id={sheen} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".28" />
          <stop offset=".38" stopColor="#fff" stopOpacity=".06" />
          <stop offset=".39" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".25" />
        </linearGradient>
        <linearGradient id={edge} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity=".3" />
          <stop offset=".03" stopColor="#fff" stopOpacity="0" />
          <stop offset=".97" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".3" />
        </linearGradient>
      </defs>
      <rect width={FW} height={FH} fill={`url(#${bg})`} />
      <Backdrop spec={spec} />

      {/* printed content */}
      <text x="24" y="44" fontSize="14" fontWeight="600" letterSpacing=".4" fill="#fff" opacity=".92" fontFamily="var(--font-plex-sans), sans-serif">
        {publisher}
      </text>
      <rect x="24" y="54" width="44" height="4" rx="2" fill={spec.accent} />
      <LicenseHubMark x={FW - 22} y={24} size={30} id={uid} />

      {image ? (
        <image href={image.src} x="60" y="82" width="180" height="140" preserveAspectRatio="xMidYMid meet" />
      ) : (
        <Glyph spec={spec} cx={150} cy={152} />
      )}

      <text fontFamily="var(--font-plex-sans), sans-serif" fontWeight="700" fill="#fff" fontSize={size} letterSpacing="-.3">
        {spec.titleLines.map((line, i) => (
          <tspan key={i} x="24" y={firstBaseline + i * lh}>
            {line}
          </tspan>
        ))}
      </text>

      {/* foot band */}
      <rect y="354" width={FW} height="46" fill="#000" opacity=".3" />
      <rect y="354" width={FW} height="2" fill={spec.accent} opacity=".85" />
      <text x="24" y="382" fontSize="13" fontWeight="600" fill="#fff" fontFamily="var(--font-plex-sans), sans-serif">
        {spec.ribbon ?? "Digital licence key"}
      </text>
      {spec.ribbon && (
        <text x={FW - 24} y="382" textAnchor="end" fontSize="10.5" fill="#fff" opacity=".7" fontFamily="var(--font-plex-mono), monospace">
          DIGITAL KEY
        </text>
      )}

      {/* lighting, over everything printed */}
      <rect width={FW} height={FH} fill={`url(#${sheen})`} />
      <rect width={FW} height={FH} fill={`url(#${edge})`} />
      <rect x=".5" y=".5" width={FW - 1} height={FH - 1} fill="none" stroke="#fff" strokeOpacity=".22" />
    </svg>
  );
}

function SpineFace({ spec, uid }: { spec: BoxSpec; uid: string }) {
  const id = `${uid}-spine`;
  const w = Math.round(FW * (D / 84)); // the spine is D cqw wide on a front that is 84 cqw wide
  const label = spec.titleLines.join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${FH}`} className="block size-full" preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={spec.to} />
          <stop offset="1" stopColor={spec.from} />
        </linearGradient>
      </defs>
      <rect width={w} height={FH} fill={`url(#${id})`} />
      <rect width={w} height={FH} fill="#000" opacity=".38" />
      <rect y="354" width={w} height="46" fill="#000" opacity=".3" />
      <rect x={w - 3} width="3" height={FH} fill={spec.accent} opacity=".8" />
      <text transform={`translate(${w / 2 + 6} 30) rotate(90)`} fontSize="17" fontWeight="700" fill="#fff" opacity=".92" fontFamily="var(--font-plex-sans), sans-serif">
        {label.length > 24 ? label.slice(0, 23) + "…" : label}
      </text>
    </svg>
  );
}

/** Quiet background texture per brand, behind the printed content. */
function Backdrop({ spec }: { spec: BoxSpec }): ReactNode {
  switch (spec.brand) {
    case "autodesk":
      return (
        <g fill="none" stroke="#fff" strokeOpacity=".06">
          {Array.from({ length: 15 }, (_, i) => <path key={i} d={`M${i * 20} 0 V400 M0 ${i * 20} H300`} />)}
        </g>
      );
    case "security":
      return (
        <g fill="none" stroke={spec.accent} strokeOpacity=".16">
          {[60, 100, 140, 180].map((r) => <circle key={r} cx="150" cy="152" r={r} />)}
        </g>
      );
    case "windows":
      return (
        <g fill="#fff">
          <path d="M120 0 H300 V220 Z" opacity=".06" />
          <path d="M0 400 L300 120 V400 Z" opacity=".05" />
        </g>
      );
    case "jetbrains":
      return (
        <g opacity=".14">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => <rect key={i} x={30 + (i % 3) * 14} y={96 + i * 32} width={80 + ((i * 37) % 120)} height="6" rx="3" fill="#fff" />)}
        </g>
      );
    default:
      return (
        <g fill="none" stroke="#fff" strokeOpacity=".1">
          <circle cx="240" cy="270" r="150" />
          <circle cx="240" cy="270" r="100" />
        </g>
      );
  }
}

const W = "#fff";

function Glyph({ spec, cx, cy }: { spec: BoxSpec; cx: number; cy: number }): ReactNode {
  const at = (scale: number, children: ReactNode) => <g transform={`translate(${cx} ${cy}) scale(${scale})`}>{children}</g>;
  switch (spec.glyph) {
    case "panes":
      return (
        <g transform={`translate(${cx - 59} ${cy - 59}) skewY(-5)`}>
          {[0, 1].flatMap((r) => [0, 1].map((c) => <rect key={`${r}${c}`} x={c * 61} y={r * 61} width="57" height="57" rx="4" fill="#bfe3ff" opacity={0.98 - (r + c) * 0.14} />))}
        </g>
      );
    case "office": {
      const tiles: [string, string, number, number][] = [["W", "#2b7cd3", 0, 0], ["X", "#1f9d62", 1, 0], ["P", "#e1572b", 0, 1], ["O", "#0f6cbd", 1, 1]];
      return (
        <g transform={`translate(${cx - 56} ${cy - 56})`}>
          {tiles.map(([l, c, x, y]) => (
            <g key={l} transform={`translate(${x * 60} ${y * 60})`}>
              <rect width="52" height="52" rx="10" fill={c} stroke="#fff" strokeOpacity=".5" />
              <text x="26" y="37" textAnchor="middle" fontSize="28" fontWeight="700" fill="#fff" fontFamily="var(--font-plex-sans), sans-serif">{l}</text>
            </g>
          ))}
        </g>
      );
    }
    case "app": {
      const a = spec.app!;
      return (
        <g transform={`translate(${cx - 56} ${cy - 56})`}>
          <rect width="112" height="112" rx={spec.brand === "jetbrains" ? 4 : 22} fill={a.tile} stroke={spec.accent} strokeOpacity=".7" strokeWidth="2" />
          <text x="56" y={a.letters.length > 2 ? 72 : 76} textAnchor="middle" fontSize={a.letters.length > 2 ? 40 : 56} fontWeight="700" fill={a.ink} fontFamily="var(--font-plex-sans), sans-serif">
            {a.letters}
          </text>
          {spec.brand === "jetbrains" && <rect x="16" y="92" width="38" height="5" fill="#fff" />}
        </g>
      );
    }
    case "shield":
      return at(
        1.6,
        <>
          <path d="M0 -34 L30 -23 V5 C30 23 14 34 0 41 C-14 34 -30 23 -30 5 V-23 Z" fill="#5eead4" />
          <path d="M0 -28 L24 -19 V4 C24 18 12 27 0 33 Z" fill="#fff" opacity=".18" />
          <path d="M-12 3 L-3 12 L15 -9" fill="none" stroke="#04201f" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        </>,
      );
    case "server":
      return (
        <g transform={`translate(${cx - 70} ${cy - 56})`}>
          {[0, 1, 2].map((i) => (
            <g key={i} transform={`translate(0 ${i * 40})`}>
              <rect width="140" height="32" rx="4" fill="#fff" opacity={0.14 + i * 0.04} stroke="#8fb8ff" strokeOpacity=".6" />
              <circle cx="16" cy="16" r="3.5" fill="#4ade80" />
              <rect x="30" y="12" width="56" height="8" rx="2" fill="#8fb8ff" opacity=".6" />
              <rect x="102" y="12" width="26" height="8" rx="2" fill="#fff" opacity=".3" />
            </g>
          ))}
        </g>
      );
    case "grid":
      return at(1.45, <g transform="translate(-44 -24)">{[0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => <rect key={`${r}${c}`} x={c * 23} y={r * 17} width="19" height="13" rx="2" fill={W} opacity={r === 0 ? 0.95 : 0.5} />))}</g>);
    case "code":
      return at(
        1.6,
        <g fill="none" stroke={W} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M-16 -22 L-38 0 L-16 22" />
          <path d="M16 -22 L38 0 L16 22" />
          <path d="M6 -28 L-6 28" opacity=".7" />
        </g>,
      );
    case "cloud":
      return at(
        1.5,
        <g fill={W} opacity=".95">
          <circle cx="-16" cy="4" r="18" />
          <circle cx="8" cy="-8" r="24" />
          <circle cx="28" cy="8" r="15" />
          <rect x="-34" y="4" width="76" height="19" rx="9" />
        </g>,
      );
    case "palette":
      return at(
        1.5,
        <>
          <circle cx="-10" cy="-6" r="24" fill="#f29400" opacity=".95" />
          <circle cx="12" cy="6" r="24" fill={W} opacity=".85" />
          <circle cx="-4" cy="18" r="20" fill="#0078c6" opacity=".9" />
        </>,
      );
    case "gear":
      return at(
        1.5,
        <>
          {[0, 45, 90, 135].map((a) => <rect key={a} x="-6" y="-32" width="12" height="64" rx="5" fill={W} opacity=".9" transform={`rotate(${a})`} />)}
          <circle r="20" fill={W} />
          <circle r="8" fill={spec.to} opacity=".85" />
        </>,
      );
    case "bars":
      return at(1.5, <g transform="translate(-38 -34)">{[30, 52, 40, 68].map((h, i) => <rect key={i} x={i * 21} y={68 - h} width="15" height={h} rx="3" fill={W} opacity={0.55 + i * 0.12} />)}</g>);
    case "book":
      return at(
        1.5,
        <g fill={W}>
          <path d="M-42 -26 H-4 V30 H-42 Z" opacity=".95" />
          <path d="M4 -26 H42 V30 H4 Z" opacity=".75" />
          <rect x="-34" y="-14" width="24" height="5" rx="2.5" fill={spec.to} />
          <rect x="12" y="-14" width="24" height="5" rx="2.5" fill={spec.to} opacity=".7" />
        </g>,
      );
  }
}
