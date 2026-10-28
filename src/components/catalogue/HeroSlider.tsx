"use client";

import Link from "next/link";
import { Pause, Play } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { BusinessArt, CreativeArt, ProductivityArt, SoftwareWeekArt } from "./BannerArt";

const DISPLAY_MS = 4500; // how long each banner stays before the next one slides in
const SLIDE_MS = 650; // duration of the slide itself

/** What a banner says. Built from the catalogue by the page; the banner never names a category itself. */
export interface BannerContent {
  id: string;
  eyebrow: string;
  headline: string;
  copy: string;
  cta: { label: string; href: string };
}

interface Theme {
  /** Background of the whole banner, text colour, and the CTA button style. */
  background: string;
  text: string;
  muted: string;
  ctaClass: string;
  art: ReactNode;
}

type Banner = BannerContent & Theme;

// Visual themes, applied to the banners in order. They carry no claims and link nowhere.
const GLOW = (rgb: string) => `radial-gradient(52rem 26rem at 88% -10%, rgb(${rgb} / 0.20), transparent 70%), radial-gradient(34rem 18rem at 0% 110%, rgb(${rgb} / 0.08), transparent 70%), var(--dark-ink)`;
const DARK = { text: "text-white", muted: "text-on-dark-muted", ctaClass: "bg-action text-on-action hover:bg-action-hover" } as const;
const THEMES: Theme[] = [
  // One dark foundation; only a faint light source changes, walking the spectrum: orange (discovery), magenta (exchange), blue (trust).
  { background: GLOW("242 148 0"), ...DARK, art: <SoftwareWeekArt /> },
  { background: GLOW("192 92 66"), ...DARK, art: <ProductivityArt /> },
  { background: GLOW("138 41 146"), ...DARK, art: <CreativeArt /> },
  { background: GLOW("0 120 198"), ...DARK, art: <BusinessArt /> },
];

const subscribeReducedMotion = (cb: () => void) => {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  q.addEventListener("change", cb);
  return () => q.removeEventListener("change", cb);
};
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Homepage hero: four banners that advance on their own and can be paused with the button in the corner. Each banner slides in from the right while the previous one leaves to the left. The loop is
 * seamless because the first banner is rendered again after the last: the track slides onto that copy,
 * then jumps back to the real first banner while no transition is running (the two are identical, so
 * nothing visible changes). Visitors who prefer reduced motion get the same rotation with no sliding.
 * The dots only show which banner is current.
 */
export function HeroSlider({ content }: { content: BannerContent[] }) {
  const BANNERS: Banner[] = content.map((c, i) => ({ ...c, ...THEMES[i % THEMES.length] }));
  const n = BANNERS.length;
  const [index, setIndex] = useState(0); // 0..n; n is the trailing copy of banner 1
  const [animate, setAnimate] = useState(true);
  const [paused, setPaused] = useState(false); // auto-advancing content must be stoppable (WCAG 2.2.2)
  const reduced = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);

  // Advance after each display period. At the trailing copy, wait for the slide to finish, then jump back.
  useEffect(() => {
    if (paused && index < n) return;
    if (index >= n) {
      const t = setTimeout(() => {
        setAnimate(false);
        setIndex(0);
      }, reduced ? 0 : SLIDE_MS + 60);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setIndex((i) => (reduced ? (i + 1) % n : i + 1)), DISPLAY_MS);
    return () => clearTimeout(t);
  }, [index, n, reduced, paused]);

  // Turn the slide transition back on once the jump back has been painted.
  useEffect(() => {
    if (animate) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setAnimate(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [animate]);

  const slides = [...BANNERS, BANNERS[0]];
  const active = index % n;

  return (
    <section aria-roledescription="carousel" aria-label="Featured campaigns" className="relative overflow-hidden">
      <div
        className="flex ease-out"
        style={{
          transform: `translate3d(${-index * 100}%,0,0)`,
          transition: animate && !reduced ? `transform ${SLIDE_MS}ms ease-out` : "none",
        }}
      >
        {slides.map((b, i) => {
          const isCopy = i === n;
          return (
            <article
              key={isCopy ? `${b.id}-copy` : b.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${(i % n) + 1} of ${n}: ${b.headline}`}
              aria-hidden={isCopy || undefined}
              inert={i !== index}
              className={cx("relative h-[22rem] w-full shrink-0 sm:h-[23rem] lg:h-[25rem]", b.text)}
              style={{ background: b.background }}
            >
              <div className="pointer-events-none absolute inset-y-0 right-0 w-[44%] py-8 sm:w-[48%] sm:py-8 lg:right-[max(0rem,calc((100vw-80rem)/2))] lg:w-[54%] lg:py-5">{b.art}</div>
              <div className="store-container relative flex h-full flex-col justify-center pb-10">
                <div className="w-[54%] max-w-md sm:w-[50%] lg:w-[44%]">
                  <p className={cx("flex items-center gap-2 font-mono text-[0.6875rem] font-medium tracking-[0.1em]", b.muted)}>
                    <span className="header-gradient-bg h-[3px] w-6" aria-hidden />
                    {b.eyebrow}
                  </p>
                  <h2 className="mt-3 text-balance font-serif text-[2rem] font-medium leading-[1.05] tracking-tight sm:text-5xl lg:text-[3.5rem]">{b.headline}</h2>
                  <p className={cx("mt-3 text-base sm:text-lg", b.muted)}>{b.copy}</p>
                  <Link
                    href={b.cta.href}
                    className={cx("mt-5 inline-flex h-11 items-center justify-center whitespace-nowrap rounded-store-sm px-5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current", b.ctaClass)}
                  >
                    {b.cta.label}
                  </Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <div className={cx("absolute inset-x-0 bottom-3", BANNERS[active].text)}>
        <div className="store-container flex items-center gap-3">
          {/* Position indicator only: not interactive. */}
          <div className="pointer-events-none flex items-center gap-2" aria-hidden>
            {BANNERS.map((b, i) => (
              <span key={b.id} className={cx("block h-1.5 rounded-full bg-current transition-all duration-300 motion-reduce:transition-none", i === active ? "w-8 opacity-100" : "w-4 opacity-35")} />
            ))}
          </div>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-pressed={paused}
            aria-label={paused ? "Play banner rotation" : "Pause banner rotation"}
            className="grid size-7 place-items-center rounded-full border border-current/40 bg-black/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          >
            {paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
          </button>
        </div>
      </div>
      {/* Hand-off from the dark hero to the light page: the brand spectrum as a hairline. */}
      <div className="header-gradient-bg pointer-events-none absolute inset-x-0 bottom-0 h-0.5" aria-hidden />
    </section>
  );
}
