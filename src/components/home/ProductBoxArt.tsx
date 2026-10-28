import { useId, type ReactNode } from "react";

// Generic software-box packaging, drawn locally as SVG. One colourway and glyph per catalogue category;
// the publisher's name is printed on the box. Nothing depicts a real product or brand.

interface Style {
  from: string;
  to: string;
  glyph: (cx: number, cy: number) => ReactNode;
}

const W = "#fff";
const shield = (cx: number, cy: number) => (
  <g transform={`translate(${cx} ${cy})`}>
    <path d="M0 -34 L30 -23 V5 C30 23 14 34 0 41 C-14 34 -30 23 -30 5 V-23 Z" fill={W} opacity=".95" />
    <path d="M-12 3 L-3 12 L15 -9" fill="none" stroke="#3d5184" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
  </g>
);
const grid = (cx: number, cy: number) => (
  <g transform={`translate(${cx - 44} ${cy - 24})`}>
    {[0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => <rect key={`${r}${c}`} x={c * 23} y={r * 17} width="19" height="13" rx="2" fill={W} opacity={r === 0 ? 0.95 : 0.5} />))}
  </g>
);
const code = (cx: number, cy: number) => (
  <g transform={`translate(${cx} ${cy})`} fill="none" stroke={W} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M-16 -22 L-38 0 L-16 22" />
    <path d="M16 -22 L38 0 L16 22" />
    <path d="M6 -28 L-6 28" opacity=".7" />
  </g>
);
const cloud = (cx: number, cy: number) => (
  <g transform={`translate(${cx} ${cy})`} fill={W}>
    <circle cx="-16" cy="4" r="18" opacity=".95" />
    <circle cx="8" cy="-8" r="24" opacity=".95" />
    <circle cx="28" cy="8" r="15" opacity=".95" />
    <rect x="-34" y="4" width="76" height="19" rx="9" opacity=".95" />
  </g>
);
const palette = (cx: number, cy: number) => (
  <g transform={`translate(${cx} ${cy})`}>
    <circle cx="-10" cy="-6" r="24" fill="#f29400" opacity=".95" />
    <circle cx="12" cy="6" r="24" fill={W} opacity=".9" style={{ mixBlendMode: "screen" }} />
    <circle cx="-4" cy="18" r="20" fill="#0078c6" opacity=".85" style={{ mixBlendMode: "screen" }} />
  </g>
);
const gear = (cx: number, cy: number) => (
  <g transform={`translate(${cx} ${cy})`}>
    {[0, 45, 90, 135].map((a) => <rect key={a} x="-6" y="-32" width="12" height="64" rx="5" fill={W} opacity=".9" transform={`rotate(${a})`} />)}
    <circle r="20" fill={W} />
    <circle r="8" fill="#3d5184" opacity=".85" />
  </g>
);
const bars = (cx: number, cy: number) => (
  <g transform={`translate(${cx - 38} ${cy - 34})`}>
    {[30, 52, 40, 68].map((h, i) => <rect key={i} x={i * 21} y={68 - h} width="15" height={h} rx="3" fill={W} opacity={0.55 + i * 0.12} />)}
  </g>
);
const book = (cx: number, cy: number) => (
  <g transform={`translate(${cx} ${cy})`} fill={W}>
    <path d="M-42 -26 H-4 V30 H-42 Z" opacity=".95" />
    <path d="M4 -26 H42 V30 H4 Z" opacity=".75" />
    <rect x="-34" y="-14" width="24" height="5" rx="2.5" fill="#c05c42" />
    <rect x="12" y="-14" width="24" height="5" rx="2.5" fill="#c05c42" opacity=".7" />
  </g>
);

const STYLES: Record<string, Style> = {
  productivity: { from: "#16a394", to: "#0b5e63", glyph: grid },
  security: { from: "#2f78e8", to: "#1b2f86", glyph: shield },
  "developer-tools": { from: "#5b6b86", to: "#1f2638", glyph: code },
  "backup-storage": { from: "#27a8e8", to: "#0a4f8a", glyph: cloud },
  "design-creative": { from: "#c0348a", to: "#5a1a6e", glyph: palette },
  "operating-systems": { from: "#2f78e8", to: "#12307a", glyph: grid },
  windows: { from: "#2f78e8", to: "#12307a", glyph: grid },
  "design-engineering": { from: "#2a8fa8", to: "#0f4258", glyph: gear },
  utilities: { from: "#f29400", to: "#c05c42", glyph: gear },
  business: { from: "#2fb06a", to: "#136640", glyph: bars },
  education: { from: "#e8742f", to: "#a63a22", glyph: book },
};
const FALLBACK: Style = { from: "#3d5184", to: "#1c2a52", glyph: grid };

const BOX = { x: 22, y: 36, w: 128, h: 180, dx: 30, dy: 20 };

/** A large upright box with a soft floor shadow. `publisher` is printed on the front face. */
export function ProductBoxArt({ category, publisher, className }: { category: string; publisher: string; className?: string }) {
  const s = STYLES[category] ?? FALLBACK;
  const { x, y, w, h, dx, dy } = BOX;
  const id = `box-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 210 250" className={className} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={s.from} />
          <stop offset="1" stopColor={s.to} />
        </linearGradient>
      </defs>
      <ellipse cx="105" cy="228" rx="82" ry="10" fill="#000" opacity=".35" />
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill={`url(#${id})`} />
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill="#000" opacity=".32" />
      <polygon points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`} fill={`url(#${id})`} />
      <polygon points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`} fill="#fff" opacity=".34" />
      <rect x={x} y={y} width={w} height={h} fill={`url(#${id})`} />
      <rect x={x} y={y} width={w} height={h} fill="none" stroke="#fff" strokeOpacity=".3" />
      <rect x={x} y={y} width="8" height={h} fill="#fff" opacity=".1" />
      <text x={x + 16} y={y + 28} fontSize="12" fontWeight="600" fill="#fff" opacity=".92" fontFamily="var(--font-plex-sans), sans-serif">
        {publisher}
      </text>
      <rect x={x + 16} y={y + 38} width="54" height="4" rx="2" fill="#fff" opacity=".45" />
      <LicenseHubMark x={x + w - 12} y={y + 10} id={id} />
      {s.glyph(x + w / 2, y + 108)}
      <rect x={x} y={y + h - 22} width={w} height="22" fill="#000" opacity=".22" />
      <rect x={x + 16} y={y + h - 13} width="46" height="4" rx="2" fill="#fff" opacity=".7" />
    </svg>
  );
}

/**
 * The LicenseHub logo as printed on the box: the same mark as the site header (rounded #3d5184 square, the Lucide
 * "key-round" glyph, the brand spectrum along its foot) with the wordmark under it. Drawn inside the box SVG, so it
 * sits on the front face in the box's own coordinates. `x` is the right edge, `y` the top. It stays smaller than the
 * publisher name, and clear of it on the left.
 */
function LicenseHubMark({ x, y, id }: { x: number; y: number; id: string }) {
  const S = 16;
  const left = x - S;
  const spectrum = `${id}-spectrum`;
  return (
    <g aria-hidden opacity=".92">
      <defs>
        <linearGradient id={spectrum} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#f29400" />
          <stop offset=".25" stopColor="#c05c42" />
          <stop offset=".5" stopColor="#8a2992" />
          <stop offset=".75" stopColor="#3d5184" />
          <stop offset="1" stopColor="#0078c6" />
        </linearGradient>
      </defs>
      <rect x={left} y={y} width={S} height={S} rx="3" fill="#3d5184" />
      <rect x={left} y={y} width={S} height={S} rx="3" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth=".6" />
      <g transform={`translate(${left + 2.5} ${y + 2}) scale(${(S - 5) / 24})`} fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
        <circle cx="16.5" cy="7.5" r=".5" fill="#fff" />
      </g>
      <rect x={left + 1} y={y + S - 1.4} width={S - 2} height="1.4" fill={`url(#${spectrum})`} />
      <text x={x} y={y + S + 8} textAnchor="end" fontSize="6.5" fontWeight="700" fill="#fff" fontFamily="var(--font-plex-sans), sans-serif">
        License<tspan fill="#ffc266">Hub</tspan>
      </text>
    </g>
  );
}
