"use client";

import Image from "next/image";
import { useRef, useState, type KeyboardEvent } from "react";
import { cx } from "@/lib/cx";
import { ProductVisual } from "./ProductVisual";

interface GalleryImage {
  src: string;
  alt: string;
}

/**
 * Product gallery. `images` holds only images the storefront may show (authorised and hosted locally);
 * with none, the deterministic category artwork is shown instead, so there is never a broken image.
 * Thumbnails appear only for two or more images. Arrow keys move between thumbnails.
 */
export function ProductGallery({ images, category, name }: { images: GalleryImage[]; category: string; name: string }) {
  const [index, setIndex] = useState(0);
  const thumbs = useRef<(HTMLButtonElement | null)[]>([]);

  if (images.length === 0) {
    return <ProductVisual category={category} className="aspect-[16/10] rounded-store border border-line" />;
  }

  const current = images[Math.min(index, images.length - 1)];
  const select = (i: number) => {
    const next = (i + images.length) % images.length;
    setIndex(next);
    thumbs.current[next]?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      select(i + 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      select(i - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      select(0);
    } else if (e.key === "End") {
      e.preventDefault();
      select(images.length - 1);
    }
  };

  return (
    <div className="space-y-3">
      <div className="relative aspect-[16/10] overflow-hidden rounded-store border border-line bg-surface-muted">
        <Image key={current.src} src={current.src} alt={current.alt || name} fill priority sizes="(min-width: 1024px) 50vw, 100vw" className="object-contain" />
      </div>
      {images.length > 1 && (
        <ul className="flex flex-wrap gap-2" role="group" aria-label={`${name} images`}>
          {images.map((img, i) => (
            <li key={img.src}>
              <button
                type="button"
                ref={(el) => {
                  thumbs.current[i] = el;
                }}
                onClick={() => setIndex(i)}
                onKeyDown={(e) => onKey(e, i)}
                aria-label={`Show image ${i + 1} of ${images.length}`}
                aria-current={i === index ? "true" : undefined}
                tabIndex={i === index ? 0 : -1}
                className={cx(
                  "relative block h-16 w-24 overflow-hidden rounded-store-sm border bg-surface-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                  i === index ? "border-primary" : "border-line hover:border-fg-subtle",
                )}
              >
                <Image src={img.src} alt="" fill sizes="96px" className="object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
