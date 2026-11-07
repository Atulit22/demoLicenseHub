"use client";

import { useState, type FormEvent } from "react";
import { centsToInput, formatMoney, parseMoneyInput } from "@/lib/admin/format";
import { call, Check, SaveMessage, SelectInput, SubmitButton, TextArea, TextInput, useSaver } from "./FormKit";

/** Reply to the customer (emailed) or add an internal note (never shown to them), optionally changing the status. */
export function SupportReply({ ticketId, status }: { ticketId: string; status: string }) {
  const { state, run, busy } = useSaver();
  const [internal, setInternal] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const next = String(f.get("status") ?? "");
    const ok = await run(() => call(`/api/admin/support/${ticketId}/messages`, { method: "POST", body: { body: String(f.get("body") ?? ""), internal, ...(next ? { status: next } : {}) } }), { saved: internal ? "Note added." : "Reply sent. The customer has been emailed." });
    if (ok) form.reset();
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <TextArea label={internal ? "Internal note (only staff see this)" : "Reply to the customer"} name="body" rows={5} required maxLength={5000} hint="Never include a full licence key: the customer can reveal their keys in their account." />
      <div className="flex flex-wrap items-end gap-4">
        <Check label="Internal note" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
        <SelectInput label="Then set status to" name="status" defaultValue="" options={[{ value: "", label: internal ? "Leave unchanged" : "Answered (default)" }, { value: "open", label: "Open" }, { value: "answered", label: "Answered" }, { value: "closed", label: "Closed" }]} className="w-48" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy}>{internal ? "Add note" : "Send reply"}</SubmitButton>
        <SaveMessage state={state} />
      </div>
      <p className="sr-only">Current status: {status}</p>
    </form>
  );
}

/**
 * Decide a pending refund request. Approving sends a refund through the refund ledger (the same rules as a refund from the order page:
 * refundable amount, revealed-key policy, provider confirmation). Declining needs a note the customer will read.
 */
export function RefundDecision({ ticketId, suggestedCents, maxCents, currency, canRefund, revealed }: { ticketId: string; suggestedCents: number; maxCents: number; currency: string; canRefund: boolean; revealed: boolean }) {
  const { state, run, busy } = useSaver();
  const [decision, setDecision] = useState<"approve" | "decline">(canRefund ? "approve" : "decline");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { decision, note: String(f.get("note") ?? "") };
    if (decision === "approve") {
      body.amountCents = parseMoneyInput(String(f.get("amount") ?? ""));
      body.revealedAcknowledged = f.get("revealedAcknowledged") === "on";
    }
    await run(() => call(`/api/admin/support/${ticketId}/refund-decision`, { method: "POST", body, headers: { "Idempotency-Key": `rrd-${ticketId}` } }), { saved: decision === "approve" ? "Refund sent to the payment provider. The customer has been emailed." : "Request declined. The customer has been emailed." });
  }
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <SelectInput label="Decision" value={decision} onChange={(e) => setDecision(e.target.value as "approve" | "decline")} options={[{ value: "approve", label: "Approve and refund", disabled: !canRefund }, { value: "decline", label: "Decline" }]} hint={canRefund ? undefined : "Only a super administrator (refunds:process) can approve a refund."} />
      {decision === "approve" && (
        <>
          <TextInput label={`Amount (${currency})`} name="amount" inputMode="decimal" required defaultValue={centsToInput(suggestedCents)} hint={`At most ${formatMoney(maxCents, currency)} remains refundable on this payment.`} />
          {revealed && <Check label="I understand the customer has already viewed this licence key; it will be withdrawn." name="revealedAcknowledged" hint="Refunding a viewed key is allowed only when REFUND_REVEALED_KEYS=allow." />}
        </>
      )}
      <TextArea label="Note to the customer" name="note" rows={3} required minLength={5} maxLength={2000} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton busy={busy} tone={decision === "decline" ? "danger" : "primary"}>{decision === "approve" ? "Approve and refund" : "Decline request"}</SubmitButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}
