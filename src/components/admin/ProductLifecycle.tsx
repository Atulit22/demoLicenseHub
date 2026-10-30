"use client";

import { useState, type FormEvent } from "react";
import { adminCall } from "@/lib/admin/client";
import { Check, SaveMessage, SubmitButton, TextInput, useSaver } from "./FormKit";

/**
 * Reference -> commercial, in place. The slug must be typed back: promotion is deliberate, and it changes what the
 * product is allowed to become, so it is never a single click. The product stays a DRAFT with no price or stock.
 */
export function PromotePanel({ id, slug }: { id: string; slug: string }) {
  const { state, run, busy } = useSaver();
  const [confirm, setConfirm] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(() => adminCall(`/api/admin/products/${id}/promote`, { method: "POST", body: { confirm } }), { saved: "Promoted. The product is now a commercial draft." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <p className="text-[13px] text-fg-muted">
        Promoting turns this publisher-information record into a commercial product <strong className="text-fg">in place</strong>: it keeps its address, name and details, and no second listing is created. It becomes a draft, so customers see no change until you price it, set up stock and activate it.
      </p>
      <TextInput label={`Type the slug (${slug}) to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" spellCheck={false} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy} disabled={confirm !== slug}>Promote to commercial</SubmitButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}

/**
 * Sets up selling keys LicenseHub holds itself: the internal "LicenseHub own stock" supplier and a mapping to this product.
 * The statement below is recorded in the audit log under the administrator's name.
 */
export function OwnStockPanel({ id }: { id: string }) {
  const { state, run, busy } = useSaver();
  const [attested, setAttested] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(() => adminCall(`/api/admin/products/${id}/own-stock`, { method: "POST", body: { attestation: true } }), { saved: "Own stock is set up. Keys can now be imported for this product." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <p className="text-[13px] text-fg-muted">Keys you hold yourself are recorded against an internal supplier, “LicenseHub own stock”. Setting it up maps this product to it, which is what allows the product to be sold once it has a price, keys and availability.</p>
      <Check label="I confirm that LicenseHub is authorised to resell this product and that the written agreement is on file." checked={attested} onChange={(e) => setAttested(e.target.checked)} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy} disabled={!attested}>Set up own stock</SubmitButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}

/** Back to reference information. The server refuses it while orders, keys, cart lines, a supplier mapping or a price depend on the product. */
export function DemotePanel({ id, slug }: { id: string; slug: string }) {
  const { state, run, busy } = useSaver();
  const [confirm, setConfirm] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(() => adminCall(`/api/admin/products/${id}/demote`, { method: "POST", body: { confirm } }), { saved: "The product is reference information again." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <p className="text-[13px] text-fg-muted">Undo a promotion. Only possible while no order, licence key, cart line, supplier mapping or LicenseHub price depends on the product; otherwise discontinue it instead.</p>
      <TextInput label={`Type the slug (${slug}) to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" spellCheck={false} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy} tone="danger" disabled={confirm !== slug}>Return to reference</SubmitButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}
