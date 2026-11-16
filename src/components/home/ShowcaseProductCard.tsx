"use client";

import Link from "next/link";
import { Check, Plus, Tag } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBasket } from "@/components/basket/BasketProvider";
import { AVAILABILITY_TEXT, describeTerm, isOrderable, formatPrice, licenceTypeLabel } from "@/lib/format";
import type { ProductView } from "@/types/catalogue";
import { ProductBox3D } from "@/components/catalogue/ProductBox3D";
import { usesFlatArtwork } from "@/lib/catalogue/boxArt";
import { ProductArtwork } from "@/components/catalogue/ProductArtwork";

const FEEDBACK_MS = 1600;

/**
 * Open product tile for dark showcase rows: large box artwork, name, licence line, price and one Add button.
 * No card container. The whole tile links to the product page (stretched link); the Add button sits above
 * it and uses the shared basket. A reference price is shown only when the catalogue has a real one.
 */
export function ShowcaseProductCard({ product, flat = false }: { product: ProductView; flat?: boolean }) {
  const { addItem, commerceOpen } = useBasket();
  const [added, setAdded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const inStock = isOrderable(product);
  const list = product.listPriceCents;
  const family = product.family;
  const hasReference = !family && !!list && product.priceCents !== null && list > product.priceCents;

  const add = async () => {
    if (!(await addItem(product.id))) return;
    setAdded(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAdded(false), FEEDBACK_MS);
  };

  return (
    <article className="group/tile relative flex h-full flex-col items-center px-1 pb-1 text-center">
      {flat || usesFlatArtwork(product) ? (
        <ProductArtwork product={product} className="w-full max-w-[15rem] rounded-store" />
      ) : (
        <ProductBox3D product={product} hover="tile" className="w-[86%] max-w-[15rem]" />
      )}
      <h3 className="mt-3 line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-snug text-white">
        <Link
          href={`/products/${product.slug}`}
          aria-label={`View details: ${product.name}`}
          className="after:absolute after:inset-0 hover:text-tb-orange focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tb-orange"
        >
          {product.name}
        </Link>
      </h3>
      <p className="mt-1 text-xs text-on-dark-muted">
        {licenceTypeLabel(product.licenceType)} · {describeTerm(product.termMonths, product.licenceType)}
      </p>
      <p className="mt-3 flex items-center justify-center gap-2 font-mono tabular-nums">
        <Tag className="size-4 text-tb-orange" aria-hidden />
        <span className="text-lg font-semibold text-tb-orange">
          {family && <span className="mr-1 text-xs font-normal text-on-dark-muted">From</span>}
          {formatPrice(family ? family.fromPriceCents : product.priceCents)}
        </span>
        {hasReference && (
          <s className="text-sm text-slate-400" aria-label={`Previous price ${formatPrice(list)}`}>
            {formatPrice(list)}
          </s>
        )}
      </p>
      {family ? (
        <Link
          href={`/products/${product.slug}`}
          className="relative z-10 mt-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-5 text-sm font-semibold text-fg transition-colors hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange"
        >
          Choose option
        </Link>
      ) : commerceOpen === false ? (
        <p className="relative z-10 mt-3 text-sm text-on-dark-muted">Not available to order</p>
      ) : (
      <button
        type="button"
        onClick={add}
        disabled={!inStock || commerceOpen !== true}
        aria-label={inStock ? `Add ${product.name} to basket` : `${product.name}: ${AVAILABILITY_TEXT[product.availability.status].toLowerCase()}`}
        className="relative z-10 mt-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-5 text-sm font-semibold text-fg transition-colors hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange disabled:cursor-not-allowed disabled:bg-white/20 disabled:text-white/50"
      >
        {added ? <Check className="size-4" aria-hidden /> : <Plus className="size-4" aria-hidden />}
        {!inStock ? AVAILABILITY_TEXT[product.availability.status] : added ? "Added" : "Add"}
      </button>
      )}
    </article>
  );
}
