"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { centsToInput, parseMoneyInput } from "@/lib/admin/format";
import { call, Check, ConfirmAction, SaveMessage, SelectInput, SubmitButton, TextInput, useSaver } from "./FormKit";
import { STORE_CURRENCY } from "@/lib/currency";

export interface CouponFormValue {
  id?: string;
  code: string;
  description: string | null;
  kind: "percent" | "fixed";
  percentBps: number | null;
  amountCents: number | null;
  currency: string | null;
  minSubtotalCents: number | null;
  publisherId: string | null;
  categoryId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  firstOrderOnly: boolean;
  active: boolean;
}

type Option = { id: string; name: string };

/** datetime-local wants "YYYY-MM-DDTHH:mm" in local time; the API takes ISO. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (v: FormDataEntryValue | null) => (typeof v === "string" && v ? new Date(v).toISOString() : null);
const intOrNull = (v: FormDataEntryValue | null) => (typeof v === "string" && v.trim() !== "" ? Number(v) : null);

/**
 * Create or edit a discount code. Once a code has been used, what it takes off (kind, amount) is fixed: the server refuses that change and
 * the fields are shown read-only here. Everything is validated again by the server.
 */
export function CouponForm({ mode, initial, used, publishers, categories, readOnly }: { mode: "create" | "edit"; initial?: CouponFormValue; used?: boolean; publishers: Option[]; categories: Option[]; readOnly?: boolean }) {
  const router = useRouter();
  const { state, run, busy } = useSaver();
  const [kind, setKind] = useState<"percent" | "fixed">(initial?.kind ?? "percent");
  const lockedPricing = mode === "edit" && Boolean(used);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      description: String(f.get("description") ?? "").trim() || null,
      minSubtotalCents: f.get("minSubtotal") ? parseMoneyInput(String(f.get("minSubtotal"))) : null,
      publisherId: f.get("publisherId") || null,
      categoryId: f.get("categoryId") || null,
      startsAt: fromLocalInput(f.get("startsAt")),
      endsAt: fromLocalInput(f.get("endsAt")),
      maxRedemptions: intOrNull(f.get("maxRedemptions")),
      maxPerCustomer: intOrNull(f.get("maxPerCustomer")),
      firstOrderOnly: f.get("firstOrderOnly") === "on",
      active: f.get("active") === "on",
    };
    if (!lockedPricing) {
      body.kind = kind;
      if (kind === "percent") {
        const pct = Number(String(f.get("percent") ?? "").replace(",", "."));
        body.percentBps = Number.isFinite(pct) && String(f.get("percent")).trim() !== "" ? Math.round(pct * 100) : null;
        body.amountCents = null;
        body.currency = null;
      } else {
        body.amountCents = parseMoneyInput(String(f.get("amount") ?? ""));
        body.currency = String(f.get("currency") ?? STORE_CURRENCY);
        body.percentBps = null;
      }
    }
    if (mode === "create") body.code = String(f.get("code") ?? "").trim().toUpperCase();
    await run(() => call<{ id: string }>(mode === "create" ? "/api/admin/coupons" : `/api/admin/coupons/${initial!.id}`, { method: mode === "create" ? "POST" : "PATCH", body }), {
      saved: mode === "create" ? "The discount code was created." : "Saved.",
      refresh: mode === "edit",
      onSaved: (data) => {
        if (mode === "create") router.push(`/admin/coupons/${data.id}`);
      },
    });
  }

  const dis = readOnly || busy;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === "create" ? (
          <TextInput label="Code" name="code" required minLength={3} maxLength={40} pattern="[A-Za-z0-9_-]{3,40}" spellCheck={false} autoCapitalize="characters" hint="What customers type at checkout. Letters, digits, - and _; stored in upper case. Cannot be changed later." disabled={dis} />
        ) : (
          <TextInput label="Code" value={initial?.code ?? ""} readOnly disabled hint="Fixed: customers and orders refer to it." />
        )}
        <TextInput label="Internal description" name="description" maxLength={300} defaultValue={initial?.description ?? ""} hint="Optional, never shown to customers." disabled={dis} />
      </div>

      <fieldset className="grid gap-3 rounded-store-sm border border-line p-3 sm:grid-cols-3" disabled={dis || lockedPricing}>
        <legend className="px-1 text-xs font-medium text-fg">Discount{lockedPricing && <span className="ml-1 font-normal text-fg-muted">(fixed: this code has been used)</span>}</legend>
        <SelectInput label="Type" value={kind} onChange={(e) => setKind(e.target.value as "percent" | "fixed")} options={[{ value: "percent", label: "Percentage off" }, { value: "fixed", label: "Fixed amount off" }]} />
        {kind === "percent" ? (
          <TextInput label="Percentage" name="percent" inputMode="decimal" required defaultValue={initial?.percentBps ? String(initial.percentBps / 100) : ""} hint="0.01 to 90." />
        ) : (
          <>
            <TextInput label="Amount" name="amount" inputMode="decimal" required defaultValue={centsToInput(initial?.amountCents)} hint="Before tax." />
            <SelectInput label="Currency" name="currency" defaultValue={initial?.currency ?? STORE_CURRENCY} options={[{ value: STORE_CURRENCY, label: STORE_CURRENCY }]} />
          </>
        )}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-3">
        <TextInput label="Minimum basket (before tax)" name="minSubtotal" inputMode="decimal" defaultValue={centsToInput(initial?.minSubtotalCents)} hint="Optional." disabled={dis} />
        <SelectInput label="Only for publisher" name="publisherId" defaultValue={initial?.publisherId ?? ""} options={[{ value: "", label: "Any publisher" }, ...publishers.map((p) => ({ value: p.id, label: p.name }))]} disabled={dis} />
        <SelectInput label="Only for category" name="categoryId" defaultValue={initial?.categoryId ?? ""} options={[{ value: "", label: "Any category" }, ...categories.map((c) => ({ value: c.id, label: c.name }))]} disabled={dis} />
        <TextInput label="Starts" name="startsAt" type="datetime-local" defaultValue={toLocalInput(initial?.startsAt ?? null)} hint="Optional. Your local time." disabled={dis} />
        <TextInput label="Ends" name="endsAt" type="datetime-local" defaultValue={toLocalInput(initial?.endsAt ?? null)} hint="Optional. The code stops working at this moment." disabled={dis} />
        <div />
        <TextInput label="Total uses allowed" name="maxRedemptions" type="number" min={1} defaultValue={initial?.maxRedemptions ?? ""} hint="Optional. Unpaid and cancelled orders do not count." disabled={dis} />
        <TextInput label="Uses per customer" name="maxPerCustomer" type="number" min={1} defaultValue={initial?.maxPerCustomer ?? ""} hint="Optional." disabled={dis} />
      </div>
      <div className="flex flex-wrap gap-6">
        <Check label="First order only" name="firstOrderOnly" defaultChecked={initial?.firstOrderOnly ?? false} hint="Only customers who have never paid for an order, and only one open order at a time may hold a first-order code (any of them)." disabled={dis} />
        <Check label="Active" name="active" defaultChecked={initial?.active ?? true} hint="Inactive codes are refused at checkout." disabled={dis} />
      </div>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>{mode === "create" ? "Create discount code" : "Save changes"}</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}

export function DeleteCoupon({ id, code }: { id: string; code: string }) {
  return (
    <ConfirmAction label="Delete code" title="Delete this discount code?" confirmLabel="Delete" request={() => call(`/api/admin/coupons/${id}`, { method: "DELETE" })} then="/admin/coupons" saved="Deleted.">
      <p><strong className="font-mono text-fg">{code}</strong> will be removed. A code that has been used on an order cannot be deleted; deactivate it instead.</p>
    </ConfirmAction>
  );
}
