"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { adminCall } from "@/lib/admin/client";
import { QuietButton, SaveMessage, SelectInput, SubmitButton, TextArea, TextInput, useSaver } from "./FormKit";

interface Option {
  id: string;
  name: string;
}

const LICENCE_TYPES = [
  { value: "", label: "Not stated" },
  { value: "perpetual", label: "Perpetual" },
  { value: "subscription", label: "Subscription" },
  { value: "second_hand", label: "Second-hand" },
];
const REGIONS = [{ value: "", label: "Not stated" }, ...["EU", "DACH", "UK", "US", "APAC", "WW"].map((r) => ({ value: r, label: r }))];

const toSlug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

/**
 * Creates a DRAFT product. The server fixes origin, status and availability, so the form cannot make something
 * sellable: after creation the product still needs a price, supplier-backed availability, stock and approval.
 */
export function ProductCreateForm({ publishers, categories, subcategories }: { publishers: Option[]; categories: Option[]; subcategories: (Option & { categoryId: string })[] }) {
  const router = useRouter();
  const { state, run, busy } = useSaver();
  const [category, setCategory] = useState(categories[0]?.id ?? "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [slug, setSlug] = useState("");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const termMonths = text("termMonths");
    const body: Record<string, unknown> = {
      name: text("name"),
      slug: text("slug"),
      publisherId: text("publisherId"),
      categoryId: text("categoryId"),
      subcategoryId: text("subcategoryId") || null,
      variantLabel: text("variantLabel") || null,
      shortDescription: text("shortDescription") || null,
      description: text("description") || null,
      platforms: text("platforms").split(",").map((p) => p.trim()).filter(Boolean),
      licenceType: text("licenceType") || null,
      region: text("region") || null,
      ...(termMonths ? { termMonths: Number(termMonths) } : {}),
    };
    await run(() => adminCall<{ id: string }>("/api/admin/products", { method: "POST", body }), { saved: "The draft product was created.", refresh: false, onSaved: (d) => router.push(`/admin/products/${d.id}`) });
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput label="Name" name="name" required maxLength={160} onChange={(e) => { if (!slugTouched) setSlug(toSlug(e.target.value)); }} />
        <TextInput label="Slug" name="slug" required maxLength={80} value={slug} onChange={(e) => { setSlugTouched(true); setSlug(e.target.value); }} pattern="[a-z0-9]+(-[a-z0-9]+)*" spellCheck={false} hint="Part of the product's web address. Lower-case letters, digits and hyphens; it cannot be changed later." />
        <SelectInput label="Publisher" name="publisherId" required options={[{ value: "", label: "Choose a publisher", disabled: true }, ...publishers.map((p) => ({ value: p.id, label: p.name }))]} defaultValue="" />
        <SelectInput label="Category" name="categoryId" required value={category} onChange={(e) => setCategory(e.target.value)} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
        <SelectInput label="Subcategory" name="subcategoryId" options={[{ value: "", label: "None" }, ...subcategories.filter((s) => s.categoryId === category).map((s) => ({ value: s.id, label: s.name }))]} />
        <TextInput label="Edition / variant label" name="variantLabel" maxLength={120} hint="For example “64-bit · lifetime licence”. Optional." />
        <SelectInput label="Licence type" name="licenceType" options={LICENCE_TYPES} />
        <TextInput label="Term (months)" name="termMonths" type="number" min={1} max={600} step={1} hint="Leave empty when the source does not say." />
        <SelectInput label="Region" name="region" options={REGIONS} />
        <TextInput label="Platforms" name="platforms" maxLength={200} hint="Comma-separated, for example Windows, macOS." />
      </div>
      <TextInput label="Short description" name="shortDescription" maxLength={300} />
      <TextArea label="Description" name="description" rows={5} maxLength={5000} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy}>Create draft</SubmitButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}

/** Copies a product's content into a new draft and opens it. Price, SKU, stock and supplier links are never copied. */
export function DuplicateProductButton({ id }: { id: string }) {
  const router = useRouter();
  const { state, run, busy } = useSaver();
  return (
    <div className="inline-flex flex-col items-start gap-1">
      <QuietButton disabled={busy} onClick={() => void run(() => adminCall<{ id: string }>(`/api/admin/products/${id}/duplicate`, { method: "POST", body: {} }), { saved: "Duplicated as a draft.", refresh: false, onSaved: (d) => router.push(`/admin/products/${d.id}`) })}>
        {busy ? "Duplicating…" : "Duplicate as draft"}
      </QuietButton>
      <SaveMessage state={state} />
    </div>
  );
}
