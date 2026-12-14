import Link from "next/link";
import { cx } from "@/lib/cx";
import type { PublisherEntry } from "@/types/catalogue";

/**
 * The five featured publisher wordmarks (public/publishers/<slug>.png, client-supplied; see docs/external-assets.md).
 * Only publishers the catalogue actually lists (at least one product) are shown, so the strip never advertises a brand the store does
 * not sell; each logo links to the publisher filter (/products?publisher=slug). No names or captions are drawn: the wordmark is the
 * content, the name is its alt text.
 */
const FEATURED = [
  { slug: "adobe", name: "Adobe" },
  { slug: "autodesk", name: "Autodesk" },
  { slug: "microsoft", name: "Microsoft" },
  { slug: "norton", name: "Norton" },
  { slug: "mcafee", name: "McAfee" },
] as const;

const TILE = "group/tile relative flex h-28 w-[calc(50%-0.375rem)] items-center justify-center overflow-hidden rounded-md bg-white px-5 shadow-[0_10px_28px_-16px_rgb(0_0_0/0.9)] ring-1 ring-inset ring-white/10 sm:h-32 sm:w-[calc(33.333%-0.67rem)] lg:h-36 lg:w-[calc(20%-0.8rem)]";

export function BrandStrip({ publishers, logos = {} }: { publishers: PublisherEntry[]; logos?: Record<string, string> }) {
  const linkable = new Set(publishers.filter((p) => p.productCount > 0).map((p) => p.slug));
  if (!FEATURED.some(({ slug }) => linkable.has(slug))) return null;
  return (
    <section aria-labelledby="brand-strip-title" className="bg-dark py-12 sm:py-16">
      <div className="store-container">
        <h2 id="brand-strip-title" className="sr-only">Featured publishers</h2>
        <ul className="mx-auto flex max-w-6xl flex-wrap justify-center gap-3 sm:gap-4">
          {FEATURED.filter(({ slug }) => linkable.has(slug)).map(({ slug, name }) => {
            // eslint-disable-next-line @next/next/no-img-element -- small static asset, aspect ratio preserved
            const img = <img src={logos[slug]?.endsWith(".png") ? logos[slug] : `/publishers/${slug}.png`} alt={name} className={cx("max-h-12 max-w-full object-contain sm:max-h-14 lg:max-h-16", linkable.has(slug) && "transition-transform duration-200 ease-out motion-safe:group-hover/tile:scale-105 motion-safe:group-focus-visible/tile:scale-105")} />;
            return (
              <li key={slug} className="contents">
                {linkable.has(slug) ? (
                  <Link
                    href={`/products?publisher=${encodeURIComponent(slug)}`}
                    className={cx(TILE, "transition-[transform,box-shadow] duration-200 motion-safe:hover:-translate-y-0.5 hover:shadow-[0_16px_30px_-14px_rgb(0_0_0/0.9)] motion-safe:focus-visible:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white")}
                  >
                    {img}
                    <span className="absolute inset-x-0 bottom-0 h-0.5 origin-left scale-x-0 bg-action transition-transform duration-200 group-hover/tile:scale-x-100 group-focus-visible/tile:scale-x-100 motion-reduce:transition-none" aria-hidden />
                  </Link>
                ) : (
                  <div className={TILE}>{img}</div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
