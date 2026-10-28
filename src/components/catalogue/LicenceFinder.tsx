"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { filterProducts } from "@/lib/filterProducts";
import { LICENCE_TYPE_LABEL, describeTerm, formatPrice, licenceTypeLabel, regionLabel } from "@/lib/format";
import { cx } from "@/lib/cx";
import { type LicenceType, type ProductView, type Region } from "@/types/catalogue";
import { ProductVisual } from "./ProductVisual";

/**
 * Interactive "find the right licence" panel. It receives the catalogue's products as props and
 * filters them with the same filterProducts() as /products, so there is one set of semantics:
 * any selected region AND any selected licence type. State is local to this section by design.
 */
const MAX_ROWS = 4;
const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function LicenceFinder({ products, regionOptions, typeOptions }: { products: ProductView[]; regionOptions: readonly Region[]; typeOptions: readonly LicenceType[] }) {
  const [regions, setRegions] = useState<Region[]>([]);
  const [types, setTypes] = useState<LicenceType[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);

  // One row per product family: the pool holds each family's first member for every region / licence mix.
  const seenFamilies = new Set<string>();
  const results = filterProducts(products, { regions, types }).filter((p) => !seenFamilies.has(p.familyId) && !!seenFamilies.add(p.familyId));
  const shown = results.slice(0, MAX_ROWS);
  const selected = shown.find((p) => p.slug === selectedSlug) ?? shown[0];
  const active = regions.length > 0 || types.length > 0;
  const clear = () => {
    setRegions([]);
    setTypes([]);
  };

  // The catalogue URL supports one region and one type, so only link filters it can express exactly.
  const exact = regions.length <= 1 && types.length <= 1;
  const params = new URLSearchParams();
  if (regions.length === 1) params.set("region", regions[0]);
  if (types.length === 1) params.set("type", types[0]);
  const catalogueHref = exact && params.size > 0 ? `/products?${params}` : "/products";

  return (
    <div className="grid gap-4 sm:grid-cols-[11.5rem_minmax(0,1fr)]">
      {/* filters */}
      <div className="self-start border border-white/20 bg-fg p-4 shadow-[0_24px_40px_-20px_rgb(0_0_0/0.7)]">
        {regionOptions.length > 0 && (
        <fieldset className="mb-4">
          <legend className="mb-2 text-xs font-medium text-bg/70">Region</legend>
          <div className="grid grid-cols-3 gap-x-2 sm:block">
          {regionOptions.map((r) => (
            <label key={r} className="flex cursor-pointer items-center gap-2.5 py-1 text-sm">
              <input type="checkbox" checked={regions.includes(r)} onChange={() => setRegions((cur) => toggle(cur, r))} className={cx("size-4 accent-primary", focusRing)} />
              {r}
            </label>
          ))}
          </div>
        </fieldset>
        )}
        <fieldset>
          <legend className="mb-2 text-xs font-medium text-bg/70">Licence type</legend>
          <div className="grid grid-cols-2 gap-x-2 sm:block">
          {typeOptions.map((t) => (
            <label key={t} className="flex cursor-pointer items-center gap-2.5 py-1 text-sm">
              <input type="checkbox" checked={types.includes(t)} onChange={() => setTypes((cur) => toggle(cur, t))} className={cx("size-4 accent-primary", focusRing)} />
              {LICENCE_TYPE_LABEL[t].replace(" licence", "")}
            </label>
          ))}
          </div>
        </fieldset>
        {active && (
          <button type="button" onClick={clear} className={cx("mt-4 text-sm text-bg/80 underline hover:text-bg", focusRing)}>
            Clear filters
          </button>
        )}
      </div>

      <div className="min-w-0 space-y-4">
        {/* results */}
        <div className="border border-white/15 bg-white/[0.06] shadow-[0_24px_40px_-24px_rgb(0_0_0/0.6)]">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5 text-xs text-bg/70">
            <span aria-live="polite">
              {results.length} of {products.length} products
            </span>
            <Link href={catalogueHref} className={cx("inline-flex items-center gap-1 underline hover:text-bg", focusRing)}>
              {exact && params.size > 0 ? "Open in catalogue" : "Open catalogue"}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </div>

          {shown.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <p className="text-sm font-medium">No licences match these filters.</p>
              <button type="button" onClick={clear} className={cx("mt-4 border border-white/30 px-4 py-2 text-sm hover:bg-white/10", focusRing)}>
                Clear filters
              </button>
            </div>
          ) : (
            <ul>
              {shown.map((p, i) => {
                const on = p.slug === selected?.slug;
                return (
                  <li key={p.slug} className={cx(i > 0 && "border-t border-white/10")}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSelectedSlug(p.slug)}
                      className={cx("flex w-full items-center gap-3 border-l-2 px-4 py-3 text-left transition-colors", focusRing, on ? "border-l-brand-orange bg-white/10" : "border-l-transparent hover:bg-white/5")}
                    >
                      <ProductVisual category={p.category.slug} className="size-10 shrink-0 rounded-[3px]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{p.name}</span>
                        <span className="block truncate font-mono text-[0.6875rem] text-bg/70">
                          {licenceTypeLabel(p.licenceType)} · {regionLabel(p.region)}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-mono text-sm">{formatPrice(p.priceCents)}</span>
                        {p.priceCents !== null && <span className="block text-[0.6875rem] text-bg/60">excl. VAT</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
              {results.length > shown.length && (
                <li className="border-t border-white/10 px-4 py-2.5 text-xs text-bg/70">+ {results.length - shown.length} more in the catalogue</li>
              )}
            </ul>
          )}
        </div>

        {/* licence summary for the selected result */}
        {selected && (
          <div className="border border-white/20 bg-surface p-4 text-fg shadow-[0_24px_40px_-20px_rgb(0_0_0/0.7)]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-fg-subtle">Licence summary</p>
                <p className="mt-0.5 truncate text-sm font-medium">{selected.name}</p>
              </div>
              <Link href={`/products/${selected.slug}`} aria-label={`View details: ${selected.name}`} className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline">
                View details <ArrowRight className="size-4" aria-hidden />
              </Link>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              {[
                ["Licence type", licenceTypeLabel(selected.licenceType)],
                ["Region", regionLabel(selected.region)],
                ["Term", describeTerm(selected.termMonths, selected.licenceType)],
                ["Devices", selected.devices === null ? "Not specified" : selected.devices === "unlimited" ? "Unlimited" : String(selected.devices)],
                ["Users", selected.users === null ? "Not specified" : String(selected.users)],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-fg-subtle">{k}</dt>
                  <dd className="font-mono text-sm">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
