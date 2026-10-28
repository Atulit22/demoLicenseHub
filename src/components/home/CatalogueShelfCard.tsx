"use client";

import Image from "next/image";
import Link from "next/link";
import { Check, Plus, Tag } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBasket } from "@/components/basket/BasketProvider";
import { cx } from "@/lib/cx";
import { discountPercent, formatPrice, isOrderable, sellingPrice } from "@/lib/format";
import type { ProductView } from "@/types/catalogue";
import { ProductBoxArt } from "./ProductBoxArt";

const FEEDBACK_MS = 1800;

const LIFT = "transition-transform duration-200 group-hover/card:-translate-y-1 motion-reduce:transform-none";
const ADD = "relative z-10 mt-4 inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-store-sm text-sm font-semibold transition-colors active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * One product of the home shelf: artwork, title, price, "Add". Borderless, so it sits on the page background.
 * The whole card links to the product page (stretched link on the title); the button sits above that link.
 * Only a LicenseHub selling price is shown; the struck-through price appears only when the catalogue stores a higher
 * list price. A product that cannot be ordered shows no price, says so, and has a disabled button. "Add" puts the
 * product in the shared basket, the same store the product page uses.
 */
export function CatalogueShelfCard({ product }: { product: ProductView }) {
  const { addItem } = useBasket();
  const [state, setState] = useState<"idle" | "added" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const orderable = isOrderable(product);
  const price = sellingPrice(product);
  const reduced = price !== null && discountPercent(price, product.listPriceCents) > 0;

  const add = () => {
    clearTimeout(timer.current);
    try {
      addItem(product.id);
      setState("added");
    } catch {
      setState("error");
    }
    timer.current = setTimeout(() => setState("idle"), FEEDBACK_MS);
  };

  return (
    <article className="group/card relative flex h-full flex-col rounded-store border border-line bg-surface transition-colors hover:border-line-strong">
      <div className="relative flex h-44 w-full items-center justify-center overflow-hidden rounded-t-store bg-surface-muted p-4 sm:h-48">
        {product.image ? (
          <Image src={product.image.src} alt="" fill sizes="(min-width: 1280px) 220px, (min-width: 640px) 28vw, 56vw" className={cx("object-contain p-4", LIFT)} />
        ) : (
          <ProductBoxArt category={product.category.slug} publisher={product.publisher.name} className={cx("h-full w-auto", LIFT)} />
        )}
      </div>

      <div className="flex flex-1 flex-col p-4">
      <p className="truncate font-mono text-[11px] uppercase tracking-[0.08em] text-fg-subtle">{product.publisher.name}</p>
      <h3 className="mt-1.5 line-clamp-3 min-h-[4.5rem] w-full break-words text-[15px] font-semibold leading-6">
        <Link
          href={`/products/${product.slug}`}
          className="after:absolute after:inset-0 hover:text-primary focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
        >
          {product.name}
          {product.variantLabel && (
            <>
              <br />
              <span className="font-normal text-fg-muted">{product.variantLabel}</span>
            </>
          )}
        </Link>
      </h3>

      <div className="mt-auto flex min-h-11 items-center pt-2">
        {price !== null && orderable ? (
          <p className="flex items-center gap-2 tabular-nums">
            <Tag className="size-4 shrink-0 text-action-ink" aria-hidden />
            <span className="text-lg font-bold text-action-ink">{formatPrice(price)}</span>
            {reduced && (
              <s className="text-sm text-fg-subtle" aria-label={`Was ${formatPrice(product.listPriceCents)}`}>
                {formatPrice(product.listPriceCents)}
              </s>
            )}
          </p>
        ) : (
          <p className="text-sm text-fg-muted">Not yet available to order</p>
        )}
      </div>

      {orderable ? (
        <button
          type="button"
          onClick={add}
          aria-label={`Add ${product.name}${product.variantLabel ? `, ${product.variantLabel},` : ""} to basket`}
          className={cx(ADD, state === "added" ? "bg-success-soft text-success" : state === "error" ? "bg-danger-soft text-danger" : "bg-action text-on-action hover:bg-action-hover")}
        >
          {state === "added" ? <Check className="size-4" aria-hidden /> : <Plus className="size-4" aria-hidden />}
          {state === "added" ? "Added" : state === "error" ? "Try again" : "Add"}
        </button>
      ) : (
        <button type="button" disabled aria-label={`${product.name}: not yet available to order`} className={cx(ADD, "cursor-not-allowed border border-line bg-surface-muted text-fg-subtle")}>
          <Plus className="size-4" aria-hidden /> Add
        </button>
      )}
      <span role="status" className="sr-only">
        {state === "added" ? `${product.name} added to basket` : state === "error" ? `${product.name} could not be added. Try again.` : ""}
      </span>
      </div>
    </article>
  );
}
