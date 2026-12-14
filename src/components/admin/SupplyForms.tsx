"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { parseMoneyInput } from "@/lib/admin/format";
import { adminCall } from "@/lib/admin/client";
import { call, Check, ConfirmAction, QuietButton, SaveMessage, SelectInput, SubmitButton, TextInput, useSaver } from "./FormKit";
import { STORE_CURRENCY } from "@/lib/currency";

const SUPPLIER_TYPES = [
  { value: "publisher", label: "Publisher" },
  { value: "distributor", label: "Distributor" },
  { value: "supplier", label: "Supplier" },
  { value: "internal", label: "Internal" },
];

export function SupplierForm({ mode, supplierId, initial, readOnly }: { mode: "create" | "edit"; supplierId?: string; initial?: { slug: string; name: string; type: string; active: boolean }; readOnly?: boolean }) {
  const router = useRouter();
  const { state, run, busy } = useSaver();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { name: f.get("name"), type: f.get("type") };
    if (mode === "create") body.slug = f.get("slug");
    else body.active = f.get("active") === "on";
    await run(() => call<{ id: string }>(mode === "create" ? "/api/admin/suppliers" : `/api/admin/suppliers/${supplierId}`, { method: mode === "create" ? "POST" : "PATCH", body }), {
      saved: mode === "create" ? "Supplier created." : "Saved.",
      refresh: mode === "edit",
      onSaved: (data) => {
        if (mode === "create") router.push(`/admin/suppliers/${data.id}`);
      },
    });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-3">
        {mode === "create" ? (
          <TextInput label="Slug" name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" spellCheck={false} hint="Lower-case letters, digits and hyphens. Cannot be changed afterwards." />
        ) : (
          <TextInput label="Slug" value={initial?.slug ?? ""} readOnly disabled hint="Fixed." />
        )}
        <TextInput label="Name" name="name" required maxLength={120} defaultValue={initial?.name} disabled={readOnly} />
        <SelectInput label="Type" name="type" defaultValue={initial?.type ?? "distributor"} options={SUPPLIER_TYPES} disabled={readOnly} />
      </div>
      {mode === "edit" && <Check label="Active" name="active" defaultChecked={initial?.active} disabled={readOnly} hint="An inactive supplier authorises nothing, even with an agreement on file." />}
      {mode === "create" && <p className="text-xs text-fg-muted">A new supplier starts inactive with no agreement on file, so it authorises nothing until both are set on purpose.</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>{mode === "create" ? "Create supplier" : "Save changes"}</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

/** Records, in words and in the audit log, that the written resale agreement is on file. Nothing sells through a supplier without it. */
export function AgreementControl({ supplierId, confirmed, readOnly }: { supplierId: string; confirmed: boolean; readOnly: boolean }) {
  const { state, run, busy } = useSaver();
  const [attest, setAttest] = useState(false);
  if (readOnly) return <p className="text-[13px] text-fg-muted">Only a super administrator can change this.</p>;
  if (confirmed) {
    return (
      <ConfirmAction
        label="Withdraw confirmation"
        title="Withdraw the agreement confirmation?"
        confirmLabel="Withdraw"
        request={() => call(`/api/admin/suppliers/${supplierId}`, { method: "PATCH", body: { agreementConfirmed: false } })}
        saved="Confirmation withdrawn."
      >
        <p>Products sold through this supplier stop being authorised for resale straight away.</p>
      </ConfirmAction>
    );
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(() => call(`/api/admin/suppliers/${supplierId}`, { method: "PATCH", body: { agreementConfirmed: true, attestation: true } }), { saved: "Agreement confirmed." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <Check label="I confirm that a signed agreement allowing Tresbizz to resell this supplier’s products is on file." checked={attest} onChange={(e) => setAttest(e.target.checked)} hint="This is recorded in the audit log under your name. Do not tick it on the supplier’s say-so alone." />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy} disabled={!attest}>Confirm agreement</SubmitButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}

// ---------- supplier product mappings ----------

interface PickerResult {
  id: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
  publisher: { name: string };
}

/** Finds a commercial product to map to. Reference products are not offered: they cannot be mapped. */
function ProductPicker({ selected, onSelect }: { selected: { id: string; name: string } | null; onSelect: (p: { id: string; name: string } | null) => void }) {
  const id = useId();
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<PickerResult[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function search() {
    setBusy(true);
    setMessage(null);
    const res = await adminCall<PickerResult[]>(`/api/admin/products?origin=commercial&pageSize=10&q=${encodeURIComponent(term.trim())}`);
    setBusy(false);
    if (!res.ok) {
      setMessage(res.messages[0] ?? "Search failed.");
      return;
    }
    setResults(res.data);
    if (res.data.length === 0) setMessage("No commercial products match. Reference products cannot be mapped.");
  }
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium">Tresbizz product</legend>
      {selected && (
        <p className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="rounded-store-sm border border-line bg-surface-muted px-2 py-1">{selected.name}</span>
          <QuietButton onClick={() => onSelect(null)}>Remove</QuietButton>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2" role="search">
        <label htmlFor={id} className="sr-only">Search commercial products</label>
        <input
          id={id}
          type="search"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
          placeholder="Search by name, SKU or publisher"
          className="h-9 w-72 max-w-full rounded-store-sm border border-line-strong bg-surface px-2.5 text-[13px]"
        />
        <QuietButton onClick={() => void search()} disabled={busy}>{busy ? "Searching…" : "Search"}</QuietButton>
      </div>
      {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
      {results && results.length > 0 && (
        <ul className="max-h-56 overflow-y-auto rounded-store-sm border border-line">
          {results.map((r) => (
            <li key={r.id} className="border-b border-line last:border-b-0">
              <button type="button" onClick={() => { onSelect({ id: r.id, name: `${r.name}${r.variantLabel ? ` · ${r.variantLabel}` : ""}` }); setResults(null); }} className="block w-full px-3 py-2 text-left text-[13px] hover:bg-surface-muted">
                <span className="font-medium">{r.name}</span>
                {r.variantLabel && <span className="text-fg-muted"> · {r.variantLabel}</span>}
                <span className="block text-xs text-fg-muted">{r.publisher.name}{r.sku ? ` · ${r.sku}` : " · no SKU"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

const MAPPING_STATUS = [
  { value: "unmapped", label: "Unmapped" },
  { value: "mapped", label: "Mapped" },
  { value: "rejected", label: "Rejected" },
];

export function MappingForm({ mode, mappingId, suppliers, initial, readOnly }: { mode: "create" | "edit"; mappingId?: string; suppliers: { id: string; name: string }[]; initial?: { supplierId: string; supplierSku: string; supplierName: string | null; variant: { id: string; name: string } | null; status: string }; readOnly?: boolean }) {
  const router = useRouter();
  const { state, run, busy } = useSaver();
  const [product, setProduct] = useState(initial?.variant ?? null);
  const [status, setStatus] = useState(initial?.status ?? "unmapped");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("supplierName") ?? "").trim() || null;
    const variantId = status === "mapped" ? (product?.id ?? null) : null;
    const body = mode === "create" ? { supplierId: f.get("supplierId"), supplierSku: f.get("supplierSku"), supplierName: name, variantId, mappingStatus: status } : { supplierName: name, variantId, mappingStatus: status };
    await run(() => call<{ id: string }>(mode === "create" ? "/api/admin/supplier-mappings" : `/api/admin/supplier-mappings/${mappingId}`, { method: mode === "create" ? "POST" : "PATCH", body }), {
      saved: mode === "create" ? "Mapping created." : "Mapping saved.",
      refresh: mode === "edit",
      onSaved: (data) => {
        if (mode === "create") router.push(`/admin/supplier-mappings/${data.id}`);
      },
    });
  }
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === "create" ? (
          <SelectInput label="Supplier" name="supplierId" required options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
        ) : (
          <TextInput label="Supplier" value={suppliers.find((s) => s.id === initial?.supplierId)?.name ?? ""} readOnly disabled />
        )}
        {mode === "create" ? <TextInput label="Supplier SKU" name="supplierSku" required maxLength={120} spellCheck={false} hint="The supplier’s own code for this product." /> : <TextInput label="Supplier SKU" value={initial?.supplierSku ?? ""} readOnly disabled hint="Fixed." />}
        <TextInput label="Supplier’s product name" name="supplierName" maxLength={200} defaultValue={initial?.supplierName ?? ""} disabled={readOnly} hint="Optional, as the supplier calls it." />
        <SelectInput label="Mapping status" value={status} onChange={(e) => setStatus(e.target.value)} options={MAPPING_STATUS} disabled={readOnly} hint="Only a mapped entry points at a product, and only a commercial product can be mapped." />
      </div>
      {status === "mapped" && !readOnly && <ProductPicker selected={product} onSelect={setProduct} />}
      {status === "mapped" && readOnly && product && <p className="text-[13px]">Mapped to <strong>{product.name}</strong></p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>{mode === "create" ? "Create mapping" : "Save mapping"}</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

/** Appends a supplier cost. Cost is what Tresbizz pays; it is kept apart from every selling price. */
export function CostForm({ mappingId }: { mappingId: string }) {
  const { state, run, busy } = useSaver();
  const [errors, setErrors] = useState<Record<string, string>>({});
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const cents = parseMoneyInput(String(f.get("cost") ?? ""));
    const currency = String(f.get("currency") ?? "").trim().toUpperCase();
    const problems: Record<string, string> = {};
    if (cents === null) problems.cost = "Enter an amount like 31.50";
    if (!/^[A-Z]{3}$/.test(currency)) problems.currency = "Use a three-letter code such as EUR.";
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const form = e.currentTarget;
    await run(() => call(`/api/admin/supplier-mappings/${mappingId}/costs`, { method: "POST", body: { costCents: cents, currency } }), { saved: "Cost recorded.", onSaved: () => form.reset() });
  }
  return (
    <form onSubmit={submit} className="grid items-end gap-3 sm:grid-cols-[1fr_8rem_auto]" noValidate>
      <TextInput label="Supplier cost (excl. VAT)" name="cost" inputMode="decimal" error={errors.cost} hint="What Tresbizz pays per licence. A new entry; earlier costs stay in the history." />
      <TextInput label="Currency" name="currency" defaultValue={STORE_CURRENCY} maxLength={3} error={errors.currency} />
      <div className="flex items-center gap-3">
        <SubmitButton busy={busy}>Record cost</SubmitButton>
      </div>
      <div className="sm:col-span-3"><SaveMessage state={state} /></div>
    </form>
  );
}
