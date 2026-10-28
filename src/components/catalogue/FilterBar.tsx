"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { LICENCE_TYPE_LABEL, SORT_LABEL } from "@/lib/format";
import { SORTS, type CatalogueQuery, type FilterFacets } from "@/types/catalogue";

type Option = { slug: string; name: string };

const select =
  "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg transition-colors hover:border-fg-subtle focus-visible:border-fg";

/**
 * Plain GET form: the URL is the single source of truth, and it works without JavaScript.
 * Controls are labelled by their empty option ("All regions"), plus an accessible name.
 * Text search lives only in the header; an active `q` is carried through as a hidden field so
 * applying a filter does not drop it.
 */
export function FilterBar({ query, publishers, categories, facets }: { query: CatalogueQuery; publishers: Option[]; categories: Option[]; facets: FilterFacets }) {
  const filtered = Boolean(query.q || query.publisher || query.category || query.subcategory || query.platform || query.region || query.type || query.edition || query.architecture || query.availability);
  // Facets are scoped to the selected category, and a filter is only drawn when it can actually narrow the list
  // (at least two values). Nothing renders as an empty or single-choice control.
  const subcategories = query.category ? facets.subcategories.filter((s) => s.category === query.category) : [];
  const categoryName = categories.find((c) => c.slug === query.category)?.name;
  const many = (n: number) => n > 1;
  return (
    <form
      method="get"
      action="/products"
      onSubmit={(e) => {
        // Keep URLs clean and shareable: leave empty filters and the default sort out of the query string.
        // Fields are disabled only while the browser reads the form, then re-enabled, so a page restored
        // via Back never shows locked controls.
        const skipped: Array<HTMLSelectElement | HTMLInputElement> = [];
        for (const el of Array.from(e.currentTarget.elements)) {
          if ((el instanceof HTMLSelectElement || el instanceof HTMLInputElement) && el.name && (el.value === "" || (el.name === "sort" && el.value === "featured"))) {
            el.disabled = true;
            skipped.push(el);
          }
        }
        setTimeout(() => skipped.forEach((el) => (el.disabled = false)), 0);
      }} className="grid grid-cols-2 items-end gap-x-3 gap-y-4 rounded-store border border-line bg-surface p-4 md:grid-cols-3 xl:grid-cols-4" aria-label="Filter and sort products">
      {query.q && <input type="hidden" name="q" value={query.q} />}
      <Select name="publisher" label="Publisher" value={query.publisher} empty="All publishers" options={publishers.map((o) => [o.slug, o.name])} />
      <Select name="category" label="Category" value={query.category} empty="All categories" options={categories.map((o) => [o.slug, o.name])} />
      {many(subcategories.length) ? (
        <Select name="subcategory" label="Version or range" value={query.subcategory} empty={`All ${categoryName ?? "ranges"}`} options={subcategories.map((s) => [s.slug, s.name])} />
      ) : (
        query.subcategory && <input type="hidden" name="subcategory" value={query.subcategory} />
      )}
      {many(facets.editions.length) && <Select name="edition" label="Edition" value={query.edition} empty="All editions" options={facets.editions.map((e) => [e, e])} />}
      {many(facets.architectures.length) && <Select name="architecture" label="Architecture" value={query.architecture} empty="All architectures" options={facets.architectures.map((a) => [a, a])} />}
      {many(facets.availability.length) && <Select name="availability" label="Availability" value={query.availability} empty="Any availability" options={[["orderable", "Available to order"], ["reference", "Reference only"]]} />}
      {many(facets.platforms.length) && <Select name="platform" label="Platform" value={query.platform} empty="All platforms" options={facets.platforms.map((p) => [p, p])} />}
      {many(facets.regions.length) && <Select name="region" label="Region" value={query.region} empty="All regions" options={facets.regions.map((r) => [r, r])} />}
      {many(facets.types.length) && <Select name="type" label="Licence type" value={query.type} empty="All types" options={facets.types.map((t) => [t, LICENCE_TYPE_LABEL[t]])} />}
      <Select name="sort" label="Sort by" value={query.sort} options={SORTS.filter((s) => s !== "relevance" || query.q).map((s) => [s, SORT_LABEL[s]])} />
      <div className="flex items-center gap-3">
        <Button type="submit" className="flex-1 xl:flex-none">Apply</Button>
        {filtered && (
          <Link href={query.category ? `/products?category=${query.category}` : "/products"} className="text-sm text-fg-muted underline hover:text-fg">
            Clear
          </Link>
        )}
      </div>
    </form>
  );
}

function Select({ name, label, value, empty, options }: { name: string; label: string; value?: string; empty?: string; options: Array<[string, string]> }) {
  return (
    <div>
      <label htmlFor={`f-${name}`} className="mb-1.5 block font-mono text-[11px] uppercase tracking-[0.08em] text-fg-subtle">{label}</label>
      <select id={`f-${name}`} name={name} defaultValue={value ?? ""} className={select}>
        {empty && <option value="">{empty}</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
    </div>
  );
}
