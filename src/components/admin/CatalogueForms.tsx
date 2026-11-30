"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { call, ConfirmAction, QuietButton, SaveMessage, SelectInput, SubmitButton, TextArea, TextInput, useSaver } from "./FormKit";

const SLUG_HINT = "Lower-case letters, digits and hyphens. A slug is part of web addresses and cannot be changed afterwards.";

/**
 * Create or edit a publisher or category (they have the same shape). On create the slug is asked for once;
 * after that it is shown, not editable, because addresses and imports refer to it.
 */
export function NamedForm({ kind, mode, endpoint, initial, readOnly, redirectBase }: { kind: "publisher" | "category"; mode: "create" | "edit"; endpoint: string; initial?: { slug: string; name: string; description: string | null }; readOnly?: boolean; /** After a create, go to `${redirectBase}/<new id>`. A plain string, not a function: this component is rendered by Server Components, which cannot pass functions to a client component. */ redirectBase?: string }) {
  const router = useRouter();
  const { state, run, busy } = useSaver();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { name: f.get("name"), description: String(f.get("description") ?? "").trim() || null };
    if (mode === "create") body.slug = f.get("slug");
    const form = e.currentTarget;
    await run(() => call<{ id: string }>(endpoint, { method: mode === "create" ? "POST" : "PATCH", body }), {
      saved: mode === "create" ? `The ${kind} was created.` : "Saved.",
      refresh: mode === "edit" || !redirectBase,
      onSaved: (data) => {
        if (mode === "create") {
          form.reset();
          if (redirectBase) router.push(`${redirectBase}/${data.id}`);
        }
      },
    });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === "create" ? (
          <TextInput label="Slug" name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" hint={SLUG_HINT} spellCheck={false} />
        ) : (
          <TextInput label="Slug" value={initial?.slug ?? ""} readOnly disabled hint="Fixed: web addresses and imports refer to it." />
        )}
        <TextInput label="Name" name="name" required maxLength={120} defaultValue={initial?.name} disabled={readOnly} />
      </div>
      <TextArea label="Description" name="description" rows={3} maxLength={2000} defaultValue={initial?.description ?? ""} disabled={readOnly} hint="Optional." />
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>{mode === "create" ? `Create ${kind}` : "Save changes"}</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

/** Deletes an empty publisher, category or subcategory. The server refuses anything still in use, with the reason. */
export function DeleteRecord({ kind, endpoint, name, then }: { kind: string; endpoint: string; name: string; then?: string }) {
  return (
    <ConfirmAction
      label={`Delete ${kind}`}
      title={`Delete ${kind}?`}
      confirmLabel="Delete"
      request={() => call(endpoint, { method: "DELETE" })}
      then={then}
      saved="Deleted."
    >
      <p><strong className="text-fg">{name}</strong> will be removed. This is only possible while nothing uses it; if products or families still refer to it the request is refused and nothing changes.</p>
    </ConfirmAction>
  );
}

export interface SubcategoryItem {
  id: string;
  slug: string;
  name: string;
  familyCount: number;
}

/** The subcategories of one category: rename, remove (only when unused) and add. */
export function SubcategoryManager({ categoryId, items, canWrite, canDelete }: { categoryId: string; items: SubcategoryItem[]; canWrite: boolean; canDelete: boolean }) {
  const { state, run, busy } = useSaver();
  const [editing, setEditing] = useState<string | null>(null);
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const form = e.currentTarget;
    await run(() => call("/api/admin/subcategories", { method: "POST", body: { categoryId, slug: f.get("slug"), name: f.get("name") } }), { saved: "Subcategory added.", onSaved: () => form.reset() });
  }
  async function rename(e: FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await run(() => call(`/api/admin/subcategories/${id}`, { method: "PATCH", body: { name: f.get("name") } }), { saved: "Renamed.", onSaved: () => setEditing(null) });
  }
  return (
    <div className="space-y-4">
      {items.length === 0 ? (
        <p className="text-[13px] text-fg-muted">This category has no subcategories.</p>
      ) : (
        <ul className="divide-y divide-line rounded-store-sm border border-line">
          {items.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]">
              {editing === s.id ? (
                <form onSubmit={(e) => rename(e, s.id)} className="flex flex-wrap items-end gap-2">
                  <TextInput label="Name" name="name" defaultValue={s.name} required maxLength={120} autoFocus />
                  <SubmitButton busy={busy}>Save</SubmitButton>
                  <QuietButton onClick={() => setEditing(null)}>Cancel</QuietButton>
                </form>
              ) : (
                <>
                  <span>
                    <span className="font-medium">{s.name}</span> <span className="font-mono text-xs text-fg-muted">{s.slug}</span>
                    <span className="ml-2 text-xs text-fg-muted">{s.familyCount} {s.familyCount === 1 ? "family" : "families"}</span>
                  </span>
                  <span className="flex gap-2">
                    {canWrite && <QuietButton onClick={() => setEditing(s.id)} aria-label={`Rename ${s.name}`}>Rename</QuietButton>}
                    {canDelete && <DeleteRecord kind="subcategory" endpoint={`/api/admin/subcategories/${s.id}`} name={s.name} />}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <form onSubmit={add} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" noValidate>
          <TextInput label="New subcategory name" name="name" required maxLength={120} />
          <TextInput label="Slug" name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" spellCheck={false} />
          <SubmitButton busy={busy}>Add</SubmitButton>
        </form>
      )}
      <SaveMessage state={state} />
    </div>
  );
}

export interface FamilyFormProps {
  familyId: string;
  current: { publisherId: string; categoryId: string; subcategoryId: string | null };
  publishers: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  subcategories: { id: string; name: string; categoryId: string }[];
  readOnly?: boolean;
}

/** Moves a family to another publisher / category / subcategory. A subcategory must belong to the chosen category. */
export function FamilyForm({ familyId, current, publishers, categories, subcategories, readOnly }: FamilyFormProps) {
  const { state, run, busy } = useSaver();
  const [categoryId, setCategoryId] = useState(current.categoryId);
  const [subcategoryId, setSubcategoryId] = useState(current.subcategoryId ?? "");
  const [publisherId, setPublisherId] = useState(current.publisherId);
  const available = subcategories.filter((s) => s.categoryId === categoryId);
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(() => call(`/api/admin/families/${familyId}`, { method: "PATCH", body: { publisherId, categoryId, subcategoryId: subcategoryId || null } }), { saved: "Family updated." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectInput label="Publisher" value={publisherId} onChange={(e) => setPublisherId(e.target.value)} disabled={readOnly} options={publishers.map((p) => ({ value: p.id, label: p.name }))} />
        <SelectInput label="Category" value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setSubcategoryId(""); }} disabled={readOnly} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
        <SelectInput label="Subcategory" value={subcategoryId} onChange={(e) => setSubcategoryId(e.target.value)} disabled={readOnly} options={[{ value: "", label: "None" }, ...available.map((s) => ({ value: s.id, label: s.name }))]} />
      </div>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>Save family</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

