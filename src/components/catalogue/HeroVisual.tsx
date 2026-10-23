import type { ReactNode } from "react";

/**
 * Hero artwork: software boxes in three category languages, a licence document behind them, and
 * HTML snippets (price, licence type, availability) overlapping like catalogue labels.
 * Original SVG built from tokens. Nothing depicts a real product, brand or licence key; the key
 * row on the document is an abstract placeholder. Decorative, so hidden from assistive tech.
 */

const OFFSET = { dx: 24, dy: 17 };

type BoxProps = {
  x: number;
  y: number;
  w: number;
  h: number;
  id: string;
  from: string;
  to: string;
  children: ReactNode;
};

/** An upright software box drawn in oblique projection: front, top and side faces. */
function Box({ x, y, w, h, id, from, to, children }: BoxProps) {
  const { dx, dy } = OFFSET;
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: from }} />
          <stop offset="1" style={{ stopColor: to }} />
        </linearGradient>
      </defs>
      {/* side and top faces */}
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill={`url(#${id})`} />
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} className="fill-black/35" />
      <polygon points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`} fill={`url(#${id})`} />
      <polygon points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`} className="fill-white/35" />
      {/* front face */}
      <rect x={x} y={y} width={w} height={h} fill={`url(#${id})`} />
      <rect x={x} y={y} width={w} height={h} className="fill-none stroke-white/25" />
      {children}
    </g>
  );
}

export function HeroVisual() {
  return (
    <div className="relative mx-auto w-full max-w-[34rem]" aria-hidden>
      <svg viewBox="0 0 620 470" className="h-auto w-full">
        {/* floor shadow */}
        <ellipse cx="300" cy="426" rx="250" ry="16" className="fill-fg/10" />

        {/* licence document */}
        <g transform="rotate(6 470 210)">
          <rect x="360" y="46" width="236" height="318" rx="6" className="fill-surface stroke-line-strong" />
          <rect x="360" y="46" width="236" height="46" rx="6" className="fill-fg" />
          <rect x="378" y="62" width="92" height="7" rx="3.5" className="fill-white/80" />
          <rect x="378" y="76" width="56" height="5" rx="2.5" className="fill-white/40" />
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x="378" y={112 + i * 16} width={i === 3 ? 90 : 190} height="5" rx="2.5" className="fill-line-strong" />
          ))}
          {[0, 1, 2].map((i) => (
            <g key={i}>
              <rect x={378 + i * 62} y="196" width="54" height="24" rx="4" className="fill-surface-muted stroke-line" />
              {[0, 1, 2].map((d) => (
                <circle key={d} cx={391 + i * 62 + d * 14} cy="208" r="2.6" className="fill-line-strong" />
              ))}
            </g>
          ))}
          <rect x="378" y="240" width="70" height="5" rx="2.5" className="fill-line-strong" />
          <rect x="378" y="252" width="120" height="5" rx="2.5" className="fill-line" />
          <circle cx="552" cy="322" r="24" className="fill-none stroke-brand-orange" strokeWidth="2" />
          <circle cx="552" cy="322" r="16" className="fill-brand-magenta/15 stroke-brand-magenta" strokeWidth="1.5" />
          <path d="M544 322 l6 6 l11 -12" className="fill-none stroke-brand-magenta" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>

        {/* productivity box (back) */}
        <Box x={216} y={86} w={142} h={206} id="box-prod" from="var(--cat-productivity)" to="#0b4f4a">
          <rect x="232" y="108" width="110" height="9" rx="4.5" className="fill-white/90" />
          <rect x="232" y="124" width="70" height="5" rx="2.5" className="fill-white/50" />
          {Array.from({ length: 3 }, (_, r) =>
            Array.from({ length: 3 }, (_, c) => (
              <rect key={`${r}${c}`} x={232 + c * 38} y={158 + r * 28} width="32" height="22" rx="2" className={r === 0 ? "fill-white/85" : "fill-white/25"} />
            )),
          )}
        </Box>

        {/* security box (front left) */}
        <Box x={64} y={150} w={152} h={226} id="box-sec" from="#1d4ed8" to="#0b1530">
          <rect x="80" y="172" width="104" height="9" rx="4.5" className="fill-white/90" />
          <rect x="80" y="188" width="64" height="5" rx="2.5" className="fill-white/50" />
          <path d="M140 224 L176 236 V268 C176 288 160 300 140 308 C120 300 104 288 104 268 V236 Z" className="fill-white/95" />
          <path d="M124 266 l12 12 l22 -24" className="fill-none stroke-cat-security" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="80" y="338" width="60" height="8" rx="2" className="fill-white/70" />
        </Box>

        {/* creative box (front right) */}
        <Box x={316} y={206} w={132} h={190} id="box-des" from="var(--brand-orange)" to="var(--brand-magenta)">
          <rect x="330" y="226" width="96" height="9" rx="4.5" className="fill-white/90" />
          <rect x="330" y="242" width="58" height="5" rx="2.5" className="fill-white/55" />
          <circle cx="368" cy="298" r="26" className="fill-white/80" />
          <circle cx="394" cy="298" r="26" className="fill-white/45" />
          <circle cx="381" cy="320" r="26" className="fill-white/30" />
          <rect x="330" y="362" width="52" height="8" rx="2" className="fill-white/70" />
        </Box>
      </svg>

      {/* catalogue labels: HTML so the text stays crisp at any size */}
      <p className="absolute left-0 top-[8%] border border-line bg-surface px-2.5 py-1.5 text-xs shadow-raised sm:left-[-2%]">
        <span className="block text-fg-subtle">Demo price</span>
        <span className="font-mono text-sm font-medium">€39.00 <span className="text-[0.6875rem] font-normal text-fg-subtle">excl. VAT</span></span>
      </p>
      <p className="absolute right-0 top-[3%] flex items-center gap-1.5 bg-fg px-2.5 py-1.5 font-mono text-[0.6875rem] text-bg shadow-raised sm:right-[-1%]">
        <span className="size-1.5 bg-brand-orange" />
        SUBSCRIPTION · 1 YEAR · EU
      </p>
      <p className="absolute bottom-[10%] right-[2%] flex items-center gap-1.5 border border-line bg-surface px-2.5 py-1.5 text-xs shadow-raised">
        <span className="size-1.5 rounded-full bg-success" />
        <span className="text-fg-subtle">Demo availability</span>
        <span className="font-medium text-success">In stock</span>
      </p>
    </div>
  );
}
