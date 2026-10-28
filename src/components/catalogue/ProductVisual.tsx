import Image from "next/image";
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

/**
 * Containment is declared here with utilities (relative + isolate + overflow-hidden), not only in
 * the .visual-bg rule, so the SVG can never escape its box even if that rule is missing.
 * Original product artwork, drawn as SVG from design tokens. No third-party images, so there is
 * nothing to license and nothing that imitates a real product. Each category gets its own scene
 * inside the same "application window" frame; the accent colour comes from `data-cat` (globals.css).
 * To change the look, edit the scenes below or the --cat-* tokens.
 *
 * `image` is an authorised, locally hosted product image (see renderableImage in lib/catalogue/views.ts).
 * When it is absent the category artwork is the fallback, so a product without usable imagery still
 * renders deterministically.
 */
export function ProductVisual({ category, className, image }: { category: string; className?: string; image?: { src: string; alt: string } | null }) {
  return (
    <div data-cat={category} className={cx("visual-bg relative isolate overflow-hidden", className)} aria-hidden>
      {/* Lifts slightly when an ancestor named group/card is hovered. */}
      <svg
        viewBox="0 0 240 150"
        preserveAspectRatio="xMidYMid meet"
        className="absolute inset-0 h-full w-full origin-bottom transition-transform duration-200 ease-out group-hover/card:-translate-y-1 group-hover/card:scale-[1.04] motion-reduce:transform-none"
      >
        {/* window behind */}
        <rect x="74" y="14" width="150" height="96" rx="5" className="fill-surface/60 stroke-white/30" />
        <g className="drop-shadow-[0_8px_10px_rgb(8_16_40/0.28)]">
          {/* front window */}
          <rect x="24" y="30" width="156" height="100" rx="5" className="fill-surface stroke-line-strong" />
          <rect x="24.5" y="30.5" width="155" height="13.5" rx="4" className="fill-surface-muted" />
          <line x1="24" x2="180" y1="44" y2="44" className="stroke-line" />
          {[33, 40, 47].map((x) => (
            <circle key={x} cx={x} cy="37" r="2.2" className="fill-line-strong" />
          ))}
          <Scene category={category} />
        </g>
      </svg>
      {image && <Image src={image.src} alt="" fill sizes="(min-width: 1024px) 25vw, 50vw" className="object-cover" />}
    </div>
  );
}

function Scene({ category }: { category: string }): ReactNode {
  switch (category) {
    case "security":
      return (
        <g>
          <path d="M102 58 L128 67 V88 C128 103 117 112 102 117 C87 112 76 103 76 88 V67 Z" className="fill-accent" />
          <path d="M91 88 l8 8 l15 -16" className="fill-none stroke-white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="34" y="60" width="28" height="4" rx="2" className="fill-line" />
          <rect x="34" y="68" width="20" height="4" rx="2" className="fill-line" />
          <rect x="144" y="104" width="28" height="4" rx="2" className="fill-line" />
          <rect x="152" y="112" width="20" height="4" rx="2" className="fill-line" />
        </g>
      );
    case "productivity":
      return (
        <g>
          {Array.from({ length: 4 }, (_, r) =>
            Array.from({ length: 5 }, (_, c) => (
              <rect
                key={`${r}-${c}`}
                x={34 + c * 28}
                y={52 + r * 16}
                width="26"
                height="14"
                rx="1.5"
                className={r === 0 ? "fill-accent" : (r + c) % 4 === 0 ? "fill-accent/25" : "fill-surface-muted"}
              />
            )),
          )}
        </g>
      );
    case "developer-tools":
      return (
        <g>
          {[
            [[0, 14, "a"], [18, 30, "l"], [52, 22, "l"]],
            [[10, 26, "l"], [40, 40, "a"]],
            [[10, 18, "a"], [32, 34, "l"], [70, 18, "l"]],
            [[20, 44, "l"], [68, 22, "a"]],
            [[10, 30, "l"], [44, 16, "a"]],
            [[0, 8, "a"]],
          ].map((line, i) =>
            line.map(([x, w, tone], j) => (
              <rect
                key={`${i}-${j}`}
                x={36 + (x as number)}
                y={54 + i * 12}
                width={w as number}
                height="5"
                rx="2.5"
                className={tone === "a" ? "fill-accent" : "fill-line-strong"}
              />
            )),
          )}
        </g>
      );
    case "backup-storage":
      return (
        <g>
          <circle cx="92" cy="86" r="14" className="fill-accent" />
          <circle cx="110" cy="78" r="19" className="fill-accent" />
          <circle cx="130" cy="88" r="13" className="fill-accent" />
          <rect x="92" y="86" width="38" height="15" className="fill-accent" />
          <path d="M111 96 V80 M104 87 l7 -7 l7 7" className="fill-none stroke-white" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="34" y="112" width="52" height="7" rx="2" className="fill-line" />
          <rect x="94" y="112" width="40" height="7" rx="2" className="fill-line" />
          <rect x="142" y="112" width="30" height="7" rx="2" className="fill-accent/30" />
        </g>
      );
    case "design-creative":
      return (
        <g>
          <circle cx="88" cy="82" r="20" className="fill-accent/85" />
          <circle cx="114" cy="82" r="20" className="fill-brand-orange/85" />
          <circle cx="101" cy="100" r="20" className="fill-brand-blue/80" />
          {[0, 1, 2, 3, 4].map((i) => (
            <rect key={i} x={36 + i * 20} y="116" width="16" height="8" rx="2" className={["fill-accent", "fill-brand-orange", "fill-brand-blue", "fill-line-strong", "fill-line"][i]} />
          ))}
          <rect x="148" y="56" width="22" height="22" rx="3" className="fill-surface-muted stroke-line-strong" />
        </g>
      );
    case "utilities":
      return (
        <g>
          {[
            [60, 70],
            [82, 108],
            [104, 86],
          ].map(([y, knob], i) => (
            <g key={i}>
              <rect x="38" y={y} width="104" height="4" rx="2" className="fill-line-strong" />
              <rect x="38" y={y} width={knob - 38} height="4" rx="2" className="fill-accent" />
              <circle cx={knob} cy={y + 2} r="6.5" className="fill-surface stroke-accent" strokeWidth="2" />
              <rect x="152" y={y - 4} width="20" height="12" rx="6" className={i === 1 ? "fill-line" : "fill-accent"} />
              <circle cx={i === 1 ? 158 : 166} cy={y + 2} r="4" className="fill-white" />
            </g>
          ))}
        </g>
      );
    case "business":
      return (
        <g>
          {[22, 36, 28, 46, 40].map((h, i) => (
            <rect key={i} x={36 + i * 15} y={118 - h} width="10" height={h} rx="1.5" className={i === 3 ? "fill-accent" : "fill-accent/35"} />
          ))}
          <line x1="32" x2="112" y1="118" y2="118" className="stroke-line-strong" />
          {[56, 68, 80, 92].map((y, i) => (
            <g key={y}>
              <rect x="124" y={y} width="16" height="5" rx="2" className="fill-line-strong" />
              <rect x="144" y={y} width={i === 1 ? 28 : 20} height="5" rx="2" className="fill-line" />
            </g>
          ))}
        </g>
      );
    case "education":
      return (
        <g>
          <g transform="rotate(-7 96 90)">
            <rect x="52" y="60" width="74" height="50" rx="4" className="fill-accent-soft stroke-accent" />
          </g>
          <g transform="rotate(5 120 92)">
            <rect x="84" y="62" width="74" height="50" rx="4" className="fill-surface stroke-line-strong" />
            <rect x="94" y="74" width="40" height="5" rx="2.5" className="fill-accent" />
            <rect x="94" y="86" width="52" height="4" rx="2" className="fill-line-strong" />
            <rect x="94" y="95" width="34" height="4" rx="2" className="fill-line" />
          </g>
        </g>
      );
    default:
      return (
        <g>
          <rect x="40" y="56" width="60" height="60" rx="6" className="fill-accent" />
          <rect x="110" y="60" width="56" height="5" rx="2.5" className="fill-line-strong" />
          <rect x="110" y="72" width="40" height="5" rx="2.5" className="fill-line" />
        </g>
      );
  }
}
