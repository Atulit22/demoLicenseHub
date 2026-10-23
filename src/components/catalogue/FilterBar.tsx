"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { LICENCE_TYPE_LABEL, SORT_LABEL } from "@/lib/format";
import { LICENCE_TYPES, REGIONS, SORTS, type CatalogueQuery } from "@/types/catalogue";

type Option = { slug: string; name: string };

const select =
  "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg";

/**
 * Plain GET form: the URL is the single source of truth, and it works without JavaScript.
 * Controls are labelled by their empty option ("All regions"), plus an accessible name.
 * Text search lives only in the header; an active `q` is carried through as a hidden field so
 * applying a filter does not drop it.
 */
export function FilterBar({ query, publishers, categories }: { query: CatalogueQuery; publishers: Option[]; categories: Option[] }) {
  const filtered = Boolean(query.q || query.publisher || query.category || query.region || query.type);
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
      }} className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-[repeat(5,minmax(0,1fr))_auto]" aria-label="Filter and sort products">
      {query.q && <input type="hidden" name="q" value={query.q} />}
      <Select name="publisher" label="Publisher" value={query.publisher} empty="All publishers" options={publishers.map((o) => [o.slug, o.name])} />
      <Select name="category" label="Category" value={query.category} empty="All categories" options={categories.map((o) => [o.slug, o.name])} />
      <Select name="region" label="Region" value={query.region} empty="All regions" options={REGIONS.map((r) => [r, r])} />
      <Select name="type" label="Product type" value={query.type} empty="All types" options={LICENCE_TYPES.map((t) => [t, LICENCE_TYPE_LABEL[t]])} />
      <Select name="sort" label="Sort by" value={query.sort} options={SORTS.map((s) => [s, SORT_LABEL[s]])} />
      <div className="flex items-center gap-3">
        <Button type="submit" className="flex-1 xl:flex-none">Apply</Button>
        {filtered && (
          <Link href="/products" className="text-sm text-fg-muted underline hover:text-fg">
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
      <label htmlFor={`f-${name}`} className="sr-only">{label}</label>
      <select id={`f-${name}`} name={name} defaultValue={value ?? ""} className={select}>
        {empty && <option value="">{empty}</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
    </div>
  );
}
