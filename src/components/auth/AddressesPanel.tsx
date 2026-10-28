"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { api, errorText, type SavedAddress } from "@/lib/auth/client";
import { Errors, Field } from "./fields";

const empty = { kind: "billing", name: "", company: "", line1: "", line2: "", city: "", region: "", postalCode: "", countryCode: "", vatId: "" };

export function AddressesPanel() {
  const [addresses, setAddresses] = useState<SavedAddress[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);

  const load = useCallback(async () => {
    const res = await api<{ addresses: SavedAddress[] }>("/api/customer/addresses");
    if (res.ok) setAddresses(res.data.addresses);
    else setErrors(errorText(res.error, res.status));
  }, []);
  useEffect(() => {
    let live = true;
    void api<{ addresses: SavedAddress[] }>("/api/customer/addresses").then((res) => {
      if (!live) return;
      if (res.ok) setAddresses(res.data.addresses);
      else setErrors(errorText(res.error, res.status));
    });
    return () => {
      live = false;
    };
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { kind: f.get("kind"), isDefault: f.get("isDefault") === "on" };
    for (const k of ["name", "company", "line1", "line2", "city", "region", "postalCode", "countryCode", "vatId"]) {
      const v = String(f.get(k) ?? "").trim();
      body[k] = k === "countryCode" ? v.toUpperCase() : v || (editing === "new" ? undefined : null);
    }
    const res = editing === "new" ? await api("/api/customer/addresses", { method: "POST", body }) : await api(`/api/customer/addresses/${editing}`, { method: "PATCH", body });
    if (!res.ok) return setErrors(errorText(res.error, res.status));
    setErrors([]);
    setEditing(null);
    await load();
  }

  async function remove(id: string) {
    const res = await api(`/api/customer/addresses/${id}`, { method: "DELETE" });
    if (!res.ok) return setErrors(errorText(res.error, res.status));
    await load();
  }

  const current = editing && editing !== "new" ? addresses?.find((a) => a.id === editing) : undefined;
  const values = current ? { ...empty, ...Object.fromEntries(Object.entries(current).map(([k, v]) => [k, v ?? ""])) } : empty;

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">Saved addresses</h2>
        {!editing && <Button onClick={() => setEditing("new")}>Add an address</Button>}
      </div>
      {errors.length > 0 && <Errors messages={errors} />}
      {editing && (
        <form key={editing} onSubmit={save} noValidate className="grid gap-4 rounded-store border border-line p-4 sm:grid-cols-2" aria-label={editing === "new" ? "Add an address" : "Edit address"}>
          <div>
            <label htmlFor="addr-kind" className="mb-1 block text-sm font-medium">Type</label>
            <select id="addr-kind" name="kind" defaultValue={values.kind as string} className="h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm">
              <option value="billing">Billing</option>
              <option value="shipping">Shipping</option>
            </select>
          </div>
          <Field label="Full name" name="name" autoComplete="name" defaultValue={values.name as string} required />
          <Field label="Company (optional)" name="company" autoComplete="organization" defaultValue={values.company as string} />
          <Field label="Address line 1" name="line1" autoComplete="address-line1" defaultValue={values.line1 as string} required />
          <Field label="Address line 2 (optional)" name="line2" autoComplete="address-line2" defaultValue={values.line2 as string} />
          <Field label="City" name="city" autoComplete="address-level2" defaultValue={values.city as string} required />
          <Field label="Region (optional)" name="region" autoComplete="address-level1" defaultValue={values.region as string} />
          <Field label="Postal code (optional)" name="postalCode" autoComplete="postal-code" defaultValue={values.postalCode as string} />
          <Field label="Country code" name="countryCode" autoComplete="country" defaultValue={values.countryCode as string} required maxLength={2} hint="Two letters, for example DE or GB." />
          <Field label="VAT number (optional)" name="vatId" defaultValue={values.vatId as string} />
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="isDefault" defaultChecked={current?.isDefault} className="size-4" /> Use as the default for this type
          </label>
          <div className="flex gap-3 sm:col-span-2">
            <Button type="submit">Save address</Button>
            <Button type="button" variant="outline" onClick={() => { setEditing(null); setErrors([]); }}>Cancel</Button>
          </div>
        </form>
      )}
      {addresses === null ? (
        <p className="text-sm text-fg-muted">Loading…</p>
      ) : addresses.length === 0 ? (
        <p className="text-sm text-fg-muted">You have no saved addresses.</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {addresses.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-4 text-sm">
              <address className="not-italic">
                <p className="font-medium">{a.name} <span className="ml-1 text-xs font-normal uppercase tracking-wide text-fg-subtle">{a.kind}{a.isDefault ? " · default" : ""}</span></p>
                {a.company && <p>{a.company}</p>}
                <p>{a.line1}{a.line2 ? `, ${a.line2}` : ""}</p>
                <p>{[a.postalCode, a.city, a.region].filter(Boolean).join(" ")}, {a.countryCode}</p>
              </address>
              <div className="flex gap-3">
                <button type="button" onClick={() => setEditing(a.id)} className="text-primary hover:underline" aria-label={`Edit address for ${a.name}, ${a.line1}`}>Edit</button>
                <button type="button" onClick={() => void remove(a.id)} className="text-danger hover:underline" aria-label={`Delete address for ${a.name}, ${a.line1}`}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
