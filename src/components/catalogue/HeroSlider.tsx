"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { BusinessArt, CreativeArt, ProductivityArt, SoftwareWeekArt } from "./BannerArt";

const DISPLAY_MS = 4500; // how long each banner stays before the next one slides in
const SLIDE_MS = 650; // duration of the slide itself

interface Banner {
  id: string;
  eyebrow: string;
  headline: string;
  copy: string;
  cta: { label: string; href: string };
  /** Background of the whole banner, text colour, and the CTA button style. */
  background: string;
  text: string;
  muted: string;
  ctaClass: string;
  art: ReactNode;
}

// Demo campaign. Banners link to catalogue filters that exist; no real discount is claimed anywhere.
const BANNERS: Banner[] = [
  {
    id: "software-week",
    eyebrow: "SOFTWARE WEEK",
    headline: "Software Week",
    copy: "Essential software. Better value.",
    cta: { label: "Explore deals", href: "/products" },
    background: "linear-gradient(105deg, #26335a 0%, #3d5184 62%, #4a64a0 100%)",
    text: "text-white",
    muted: "text-white/75",
    ctaClass: "bg-action text-on-action hover:bg-action-hover",
    art: <SoftwareWeekArt />,
  },
  {
    id: "productivity",
    eyebrow: "PRODUCTIVITY",
    headline: "Work smarter.",
    copy: "Office and productivity tools for every workspace.",
    cta: { label: "Shop productivity", href: "/products?category=productivity" },
    background: "linear-gradient(105deg, #ffffff 0%, #eaf3fb 55%, #d3e8f8 100%)",
    text: "text-fg",
    muted: "text-tb-channel",
    ctaClass: "bg-action text-on-action hover:bg-action-hover",
    art: <ProductivityArt />,
  },
  {
    id: "creative",
    eyebrow: "CREATIVE",
    headline: "Create without limits.",
    copy: "Professional tools for design, media and creative work.",
    cta: { label: "Explore creative", href: "/products?category=design-creative" },
    background: "linear-gradient(105deg, #4a1658 0%, #8a2992 100%)",
    text: "text-white",
    muted: "text-white/80",
    ctaClass: "bg-action text-on-action hover:bg-action-hover",
    art: <CreativeArt />,
  },
  {
    id: "business",
    eyebrow: "BUSINESS",
    headline: "Built for business.",
    copy: "Software for teams, infrastructure and everyday operations.",
    cta: { label: "View business software", href: "/products?category=business" },
    background: "linear-gradient(105deg, #fff6e8 0%, #ffe5bf 58%, #f9c985 100%)",
    text: "text-fg",
    muted: "text-[#4d3a2c]",
    ctaClass: "bg-tb-channel text-white hover:bg-[#33446f]",
    art: <BusinessArt />,
  },
];

const subscribeReducedMotion = (cb: () => void) => {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  q.addEventListener("change", cb);
  return () => q.removeEventListener("change", cb);
};
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Homepage hero: four local demo campaign banners that advance on their own, forever, with no manual
 * controls. Each banner slides in from the right while the previous one leaves to the left. The loop is
 * seamless because the first banner is rendered again after the last: the track slides onto that copy,
 * then jumps back to the real first banner while no transition is running (the two are identical, so
 * nothing visible changes). Visitors who prefer reduced motion get the same rotation with no sliding.
 * The dots only show which banner is current.
 */
export function HeroSlider() {
  const n = BANNERS.length;
  const [index, setIndex] = useState(0); // 0..n; n is the trailing copy of banner 1
  const [animate, setAnimate] = useState(true);
  const reduced = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);

  // Advance after each display period. At the trailing copy, wait for the slide to finish, then jump back.
  useEffect(() => {
    if (index >= n) {
      const t = setTimeout(() => {
        setAnimate(false);
        setIndex(0);
      }, reduced ? 0 : SLIDE_MS + 60);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setIndex((i) => (reduced ? (i + 1) % n : i + 1)), DISPLAY_MS);
    return () => clearTimeout(t);
  }, [index, n, reduced]);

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
    <section aria-roledescription="carousel" aria-label="Featured campaigns" className="relative overflow-hidden border-b border-line">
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
                    DEMO CAMPAIGN · {b.eyebrow}
                  </p>
                  <h2 className="mt-3 text-balance text-[1.875rem] font-bold leading-[1.05] tracking-tight sm:text-4xl lg:text-5xl">{b.headline}</h2>
                  <p className={cx("mt-3 text-base sm:text-lg", b.muted)}>{b.copy}</p>
                  <Link
                    href={b.cta.href}
                    className={cx("mt-5 inline-flex h-11 items-center justify-center whitespace-nowrap rounded-store-sm px-5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current", b.ctaClass)}
                  >
                    {b.cta.label}
                  </Link>
                  <p className={cx("mt-3 font-mono text-[0.6875rem] tracking-[0.06em] opacity-80", b.muted)}>Demo offer · sample prices · no real purchase</p>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Position indicator only: not interactive. */}
      <div className={cx("pointer-events-none absolute inset-x-0 bottom-4", BANNERS[active].text)} aria-hidden>
        <div className="store-container flex items-center gap-2">
          {BANNERS.map((b, i) => (
            <span key={b.id} className={cx("block h-1.5 rounded-full bg-current transition-all duration-300 motion-reduce:transition-none", i === active ? "w-8 opacity-100" : "w-4 opacity-35")} />
          ))}
        </div>
      </div>
    </section>
  );
}
