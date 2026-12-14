"use client";

import { useState, type FormEvent } from "react";
import { centsToInput, formatMoney, parseMoneyInput } from "@/lib/admin/format";
import { call, Check, ConfirmAction, SaveMessage, SelectInput, SubmitButton, TextArea, TextInput, useSaver } from "./FormKit";
import { STORE_CURRENCY } from "@/lib/currency";

const STATUSES = ["draft", "pending_review", "active", "inactive", "discontinued"] as const;
const LABELS: Record<string, string> = { draft: "Draft", pending_review: "Pending review", active: "Active", inactive: "Inactive", discontinued: "Discontinued" };
const REGIONS = ["EU", "DACH", "UK", "US", "APAC", "WW"];

export interface ProductEditorValues {
  name: string;
  variantLabel: string | null;
  sku: string | null;
  shortDescription: string | null;
  description: string | null;
  features: string[];
  platforms: string[];
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  devices: number | null;
  devicesUnlimited: boolean;
  users: number | null;
  region: string | null;
  taxClass: string;
  bestSeller: boolean;
  lowStockThreshold: number | null;
  status: string;
}

const lines = (v: string) => v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const orNull = (v: FormDataEntryValue | null) => (String(v ?? "").trim() === "" ? null : String(v).trim());

/** A whole-number field that may be left empty ("not stated"). Returns the number, null, or an error message. */
function intField(f: FormData, key: string, label: string): number | null | { error: string } {
  const raw = String(f.get(key) ?? "").trim();
  if (raw === "") return null;
  if (!/^\d{1,9}$/.test(raw)) return { error: `${label} must be a whole number, or empty when not stated` };
  return Number(raw);
}

/**
 * The product editor. Fields that are unknown stay empty ("Not stated"): nothing here makes an administrator invent
 * a value. The origin, slug, prices, availability, images and provenance are not editable here by design.
 */
export function ProductEditor({ productId, origin, initial, readOnly, canApprove }: { productId: string; origin: "reference" | "commercial"; initial: ProductEditorValues; readOnly: boolean; canApprove: boolean }) {
  const { state, run, busy } = useSaver();
  const [unlimited, setUnlimited] = useState(initial.devicesUnlimited);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const statusOptions = STATUSES.map((s) => ({
    value: s,
    label: LABELS[s],
    // The server enforces both rules; the form just does not offer what it would refuse.
    disabled: s !== initial.status && ((origin === "reference" && (s === "active" || s === "pending_review")) || (s === "active" && !canApprove)),
  }));

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const problems: Record<string, string> = {};
    const num = (key: string, label: string) => {
      const v = intField(f, key, label);
      if (v !== null && typeof v === "object") {
        problems[key] = v.error;
        return null;
      }
      return v;
    };
    const termMonths = num("termMonths", "Term");
    const devices = unlimited ? null : num("devices", "Devices");
    const users = num("users", "Users");
    const lowStockThreshold = num("lowStockThreshold", "Low-stock threshold");
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const body = {
      name: String(f.get("name") ?? ""),
      variantLabel: orNull(f.get("variantLabel")),
      sku: orNull(f.get("sku")),
      shortDescription: orNull(f.get("shortDescription")),
      description: orNull(f.get("description")),
      features: lines(String(f.get("features") ?? "")),
      platforms: String(f.get("platforms") ?? "").split(",").map((p) => p.trim()).filter(Boolean),
      licenceType: orNull(f.get("licenceType")),
      region: orNull(f.get("region")),
      taxClass: String(f.get("taxClass") ?? "unknown"),
      bestSeller: f.get("bestSeller") === "on",
      termMonths,
      devices,
      devicesUnlimited: unlimited,
      users,
      lowStockThreshold,
      status: String(f.get("status") ?? initial.status),
    };
    await run(() => call(`/api/admin/products/${productId}`, { method: "PATCH", body }), { saved: "Product saved." });
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <fieldset disabled={readOnly || busy} className="space-y-6">
        <section className="space-y-3" aria-labelledby="pe-identity">
          <h3 id="pe-identity" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Identity</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput label="Name" name="name" required maxLength={200} defaultValue={initial.name} />
            <TextInput label="Variant label" name="variantLabel" maxLength={120} defaultValue={initial.variantLabel ?? ""} hint="For example “1 device” or “Family”. Leave empty if there is none." />
            <TextInput label="SKU" name="sku" maxLength={64} defaultValue={initial.sku ?? ""} spellCheck={false} hint="Empty until a supplier or Tresbizz assigns one. Never guessed." />
            <TextInput label="Platforms" name="platforms" defaultValue={initial.platforms.join(", ")} hint="Comma-separated, for example Windows, macOS." />
          </div>
        </section>

        <section className="space-y-3" aria-labelledby="pe-licence">
          <h3 id="pe-licence" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Licence</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SelectInput label="Licence type" name="licenceType" defaultValue={initial.licenceType ?? ""} options={[{ value: "", label: "Not stated" }, { value: "subscription", label: "Subscription" }, { value: "perpetual", label: "Perpetual" }, { value: "second_hand", label: "Second-hand" }]} />
            <SelectInput label="Region" name="region" defaultValue={initial.region ?? ""} options={[{ value: "", label: "Not stated" }, ...REGIONS.map((r) => ({ value: r, label: r }))]} />
            <TextInput label="Term (months)" name="termMonths" inputMode="numeric" defaultValue={initial.termMonths ?? ""} error={errors.termMonths} hint="Empty = not stated." />
            <SelectInput label="Tax class" name="taxClass" defaultValue={initial.taxClass} options={[{ value: "unknown", label: "Unknown" }, { value: "standard", label: "Standard" }, { value: "reduced", label: "Reduced" }, { value: "zero", label: "Zero" }, { value: "exempt", label: "Exempt" }]} hint="A class, not a rate: rates come from the tax rules." />
            <TextInput label="Devices" name="devices" inputMode="numeric" defaultValue={initial.devices ?? ""} disabled={unlimited} error={errors.devices} hint="Empty = not stated." />
            <Check label="Unlimited devices" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} className="self-end pb-2" />
            <TextInput label="Users" name="users" inputMode="numeric" defaultValue={initial.users ?? ""} error={errors.users} hint="Empty = not stated." />
            {origin === "commercial" && <TextInput label="Low-stock threshold" name="lowStockThreshold" inputMode="numeric" defaultValue={initial.lowStockThreshold ?? ""} error={errors.lowStockThreshold} hint="Flagged low at or below this many available keys. Empty = the default in Business settings." />}
            <Check label="Best seller" name="bestSeller" defaultChecked={initial.bestSeller} hint="Lists the product under Best Sellers on the home page." className="self-end pb-2" />
          </div>
        </section>

        <section className="space-y-3" aria-labelledby="pe-content">
          <h3 id="pe-content" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Content</h3>
          <TextInput label="Short description" name="shortDescription" maxLength={500} defaultValue={initial.shortDescription ?? ""} />
          <TextArea label="Description" name="description" rows={6} maxLength={8000} defaultValue={initial.description ?? ""} />
          <TextArea label="Features" name="features" rows={5} defaultValue={initial.features.join("\n")} hint="One feature per line." />
        </section>

        <section className="space-y-3" aria-labelledby="pe-life">
          <h3 id="pe-life" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Lifecycle</h3>
          <div className="max-w-xs">
            <SelectInput
              label="Status"
              name="status"
              defaultValue={initial.status}
              options={statusOptions}
              hint={origin === "reference" ? "A reference product is publisher information only: it cannot be activated or put into review." : canApprove ? "Activating a product is an approval and is recorded in the audit log." : "Activating a product needs the approve permission."}
            />
          </div>
        </section>
      </fieldset>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>Save product</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

// ---------- availability ----------

const AVAILABILITY = [
  { value: "unknown", label: "Unknown" },
  { value: "in_stock", label: "In stock" },
  { value: "low_stock", label: "Low stock" },
  { value: "out_of_stock", label: "Out of stock" },
  { value: "unavailable", label: "Unavailable" },
];

/** Tresbizz's own availability. Marking something available is only offered where the domain rules would allow it. */
export function AvailabilityForm({ productId, current, canSetAvailable, readOnly }: { productId: string; current: string; canSetAvailable: boolean; readOnly: boolean }) {
  const { state, run, busy } = useSaver();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const availability = String(new FormData(e.currentTarget).get("availability"));
    await run(() => call(`/api/admin/products/${productId}/availability`, { method: "POST", body: { availability } }), { saved: "Availability updated." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="max-w-xs">
        <SelectInput
          label="Tresbizz availability"
          name="availability"
          defaultValue={current}
          disabled={readOnly || busy}
          options={AVAILABILITY.map((o) => ({ ...o, disabled: !canSetAvailable && (o.value === "in_stock" || o.value === "low_stock") && o.value !== current }))}
          hint={canSetAvailable ? "Supplier-reported availability is separate and is not changed here." : "In stock / low stock can only be set for a commercial product covered by a mapped, active supplier with a confirmed agreement."}
        />
      </div>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>Save availability</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

// ---------- prices ----------

export interface PriceRowValue {
  currency: string;
  referencePriceCents: number | null;
  sellingPriceCents: number | null;
  listPriceCents: number | null;
  taxInclusive: boolean;
}

function PriceRow({ productId, value, origin, readOnly, isNew }: { productId: string; value: PriceRowValue; origin: "reference" | "commercial"; readOnly: boolean; isNew: boolean }) {
  const { state, run, busy } = useSaver();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const noLicensehubPrice = origin !== "commercial";

  function cents(f: FormData, key: string, label: string, problems: Record<string, string>): number | null {
    const raw = String(f.get(key) ?? "").trim();
    if (raw === "") return null;
    const c = parseMoneyInput(raw);
    if (c === null) problems[key] = `${label}: enter an amount like 49.90`;
    return c;
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const problems: Record<string, string> = {};
    const currency = String(f.get("currency") ?? value.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) problems.currency = "Use a three-letter code such as EUR.";
    const body = {
      currency,
      referencePriceCents: cents(f, "reference", "Publisher price", problems),
      sellingPriceCents: cents(f, "selling", "Selling price", problems),
      listPriceCents: cents(f, "list", "List price", problems),
      taxInclusive: f.get("taxInclusive") === "on",
    };
    setErrors(problems);
    if (Object.keys(problems).length) return;
    await run(() => call(`/api/admin/products/${productId}/price`, { method: "POST", body }), { saved: "Price saved." });
  }

  return (
    <form onSubmit={submit} className="space-y-3 border-b border-line py-4 first:pt-0 last:border-b-0 last:pb-0" noValidate aria-label={isNew ? "Add a currency" : `Prices in ${value.currency}`}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {isNew ? <TextInput label="Currency" name="currency" defaultValue={value.currency} maxLength={3} error={errors.currency} disabled={readOnly} hint="ISO code" /> : (
          <div>
            <p className="mb-1 text-xs font-medium">Currency</p>
            <p className="flex h-9 items-center font-mono text-[13px]">{value.currency}</p>
          </div>
        )}
        <TextInput label="Publisher reference price" name="reference" inputMode="decimal" defaultValue={centsToInput(value.referencePriceCents)} error={errors.reference} disabled={readOnly} hint="The publisher’s list price. Information only; never charged." />
        <TextInput label="Tresbizz selling price" name="selling" inputMode="decimal" defaultValue={centsToInput(value.sellingPriceCents)} error={errors.selling} disabled={readOnly || noLicensehubPrice} hint={noLicensehubPrice ? "Not available for a reference product." : "What Tresbizz charges. The only price an order can use."} />
        <TextInput label="Tresbizz list (“was”) price" name="list" inputMode="decimal" defaultValue={centsToInput(value.listPriceCents)} error={errors.list} disabled={readOnly || noLicensehubPrice} hint="Only for a genuine reduction; higher than the selling price." />
        <Check label="Amounts include VAT" name="taxInclusive" defaultChecked={value.taxInclusive} disabled={readOnly} hint="How the amounts were published. The tax rules decide the rest." className="self-end pb-1" />
      </div>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>{isNew ? "Add price" : "Save prices"}</SubmitButton>
          {!isNew && (
            <ConfirmAction
              label="Clear all prices"
              title={`Clear the ${value.currency} prices?`}
              confirmLabel="Clear prices"
              request={() => call(`/api/admin/products/${productId}/price`, { method: "POST", body: { currency: value.currency, referencePriceCents: null, sellingPriceCents: null, listPriceCents: null, taxInclusive: false } })}
              saved="Prices cleared."
            >
              <p>The {value.currency} price row (currently {formatMoney(value.sellingPriceCents ?? value.referencePriceCents, value.currency)}) is removed. The change is recorded in the audit log.</p>
            </ConfirmAction>
          )}
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

/** One row per currency that has a price, plus one to add another. Amounts are typed in major units and sent as whole cents. */
export function PriceForm({ productId, origin, prices, readOnly }: { productId: string; origin: "reference" | "commercial"; prices: PriceRowValue[]; readOnly: boolean }) {
  return (
    <div>
      {prices.length === 0 && <p className="mb-3 text-[13px] text-fg-muted">No price is recorded for this product in any currency.</p>}
      {prices.map((p) => (
        <PriceRow key={p.currency} productId={productId} value={p} origin={origin} readOnly={readOnly} isNew={false} />
      ))}
      {!readOnly && <PriceRow key={`new-${prices.length}`} productId={productId} value={{ currency: prices.length ? "" : STORE_CURRENCY, referencePriceCents: null, sellingPriceCents: null, listPriceCents: null, taxInclusive: false }} origin={origin} readOnly={false} isNew />}
    </div>
  );
}
