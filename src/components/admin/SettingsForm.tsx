"use client";

import type { FormEvent } from "react";
import { call, SaveMessage, SubmitButton, TextArea, TextInput, useSaver } from "./FormKit";

export interface SettingsValue {
  legalName: string | null;
  tradingName: string | null;
  address: string | null;
  registrationNo: string | null;
  vatId: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
  invoicePrefix: string;
  invoiceFooter: string | null;
  lowStockThreshold: number;
  expiryWarningDays: number;
}

/** Business details. Invoices copy the seller details at the moment they are issued; changing them later never alters an issued invoice. */
export function SettingsForm({ initial, readOnly }: { initial: SettingsValue; readOnly: boolean }) {
  const { state, run, busy } = useSaver();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => String(f.get(k) ?? "");
    await run(() => call("/api/admin/settings", { method: "PATCH", body: {
      legalName: str("legalName"), tradingName: str("tradingName"), address: str("address"), registrationNo: str("registrationNo"), vatId: str("vatId"),
      supportEmail: str("supportEmail"), supportPhone: str("supportPhone"), invoicePrefix: str("invoicePrefix").toUpperCase(), invoiceFooter: str("invoiceFooter"),
      lowStockThreshold: Number(str("lowStockThreshold")), expiryWarningDays: Number(str("expiryWarningDays")),
    } }), { saved: "Settings saved." });
  }
  const d = readOnly;
  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={d}>
        <legend className="mb-2 text-[13px] font-semibold">Seller (printed on invoices)</legend>
        <TextInput label="Legal name" name="legalName" maxLength={200} defaultValue={initial.legalName ?? ""} hint="The registered company name." />
        <TextInput label="Trading name" name="tradingName" maxLength={200} defaultValue={initial.tradingName ?? ""} hint="Optional, if different." />
        <TextArea label="Registered address" name="address" rows={3} maxLength={500} defaultValue={initial.address ?? ""} className="sm:col-span-2" />
        <TextInput label="Company registration number" name="registrationNo" maxLength={100} defaultValue={initial.registrationNo ?? ""} />
        <TextInput label="VAT / tax number" name="vatId" maxLength={50} defaultValue={initial.vatId ?? ""} />
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={d}>
        <legend className="mb-2 text-[13px] font-semibold">Support contact</legend>
        <TextInput label="Support email" name="supportEmail" type="email" maxLength={254} defaultValue={initial.supportEmail ?? ""} />
        <TextInput label="Support phone" name="supportPhone" maxLength={50} defaultValue={initial.supportPhone ?? ""} hint="Optional." />
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3" disabled={d}>
        <legend className="mb-2 text-[13px] font-semibold">Invoices and stock</legend>
        <TextInput label="Invoice number prefix" name="invoicePrefix" required maxLength={12} pattern="[A-Za-z0-9-]{1,12}" defaultValue={initial.invoicePrefix} hint="Numbers look like PREFIX-2026-000001. Applies to invoices issued from now on." />
        <TextInput label="Low-stock alert at" name="lowStockThreshold" type="number" min={0} max={10000} required defaultValue={initial.lowStockThreshold} hint="Products with this many available keys or fewer are flagged." />
        <TextInput label="Warn about expiring stock" name="expiryWarningDays" type="number" min={1} max={365} required defaultValue={initial.expiryWarningDays} hint="Days before a supplier-confirmed expiry at which unsold keys are flagged to the operators (1 to 365). Only recorded dates count; none is estimated." />
        <div />
        <TextArea label="Invoice footer" name="invoiceFooter" rows={3} maxLength={1000} defaultValue={initial.invoiceFooter ?? ""} className="sm:col-span-3" hint="Optional: payment terms, legal notes your adviser requires. Nothing is added automatically." />
      </fieldset>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>Save settings</SubmitButton>
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}
