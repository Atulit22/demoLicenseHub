"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { adminCall } from "@/lib/admin/client";
import { formatMoney, parseMoneyInput } from "@/lib/admin/format";
import { Check, ConfirmDialog, QuietButton, SelectInput, TextInput } from "./FormKit";
import { EmptyState, Panel, StatusBadge, Td, Th, TableWrap, tableClass, trClass } from "./ui";

export interface RefundRowView {
  id: string;
  paymentId: string;
  orderItemId: string | null;
  amountCents: number;
  currency: string;
  reason: string;
  status: string;
  actor: string;
  providerRefundId: string | null;
  failureCode: string | null;
  attempts: number;
  createdAt: string;
  completedAt: string | null;
}
export interface RefundablePayment {
  paymentId: string;
  provider: string;
  currency: string;
  paidCents: number;
  refundedCents: number;
  pendingCents: number;
  refundableCents: number;
  status: string;
}
export interface RefundItemView {
  id: string;
  name: string;
  totalCents: number;
  revealed: number;
  live: number;
}

/** What each status means to the person reading it. "Processing" is never presented as money returned. */
const STATUS_TEXT: Record<string, string> = {
  requested: "Requested, not yet sent",
  processing: "Processing at the provider (not confirmed)",
  succeeded: "Refunded (provider confirmed)",
  failed: "Failed: the customer has NOT been refunded",
};
const FAILURE_TEXT: Record<string, string> = {
  provider_not_configured: "No payment provider is configured",
  provider_error: "The provider could not be reached or refused the request",
  provider_declined: "The provider declined the refund",
};

/**
 * The refund area of the order page. Everything shown is what the server computed (paid, refunded, pending, remaining); the amount
 * field only helps the person avoid a refusal: the server re-checks every rule (remaining amount, line total, revealed licences,
 * permission) and answers with the reason when it says no.
 */
export function RefundPanel({ orderNumber, payments, items, refunds, canRefund }: { orderNumber: string; payments: RefundablePayment[]; items: RefundItemView[]; refunds: RefundRowView[]; canRefund: boolean }) {
  const itemName = (id: string | null) => (id ? items.find((i) => i.id === id)?.name ?? "One item" : "Whole order");
  return (
    <Panel title="Refunds" flush>
      {payments.length === 0 ? (
        <EmptyState title="Nothing to refund">This order has no settled payment, so there is nothing to refund. An unpaid order is cancelled instead.</EmptyState>
      ) : (
        <div className="divide-y divide-line">
          {payments.map((p) => (
            <PaymentRefunds key={p.paymentId} orderNumber={orderNumber} payment={p} items={items} canRefund={canRefund} />
          ))}
        </div>
      )}
      {refunds.length > 0 && (
        <TableWrap label="Refund history">
          <table className={tableClass}>
            <thead>
              <tr><Th>When</Th><Th align="right">Amount</Th><Th>Covers</Th><Th>Status</Th><Th>Reason</Th><Th>By</Th><Th>Provider reference</Th><Th>{""}</Th></tr>
            </thead>
            <tbody>
              {refunds.map((r) => (
                <tr key={r.id} className={trClass}>
                  <Td className="whitespace-nowrap text-fg-muted">{new Date(r.createdAt).toLocaleString("en-IE", { dateStyle: "medium", timeStyle: "short" })}</Td>
                  <Td align="right">{formatMoney(r.amountCents, r.currency)}</Td>
                  <Td>{itemName(r.orderItemId)}</Td>
                  <Td>
                    <StatusBadge value={r.status} label={STATUS_TEXT[r.status] ?? r.status} />
                    {r.failureCode && <div className="mt-0.5 text-xs text-fg-muted">{FAILURE_TEXT[r.failureCode] ?? r.failureCode}{r.attempts > 1 ? ` (attempt ${r.attempts})` : ""}</div>}
                  </Td>
                  <Td>{r.reason}</Td>
                  <Td>{r.actor}</Td>
                  <Td mono>{r.providerRefundId ?? "—"}</Td>
                  <Td>{canRefund && r.status === "failed" ? <RetryButton refundId={r.id} /> : null}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Panel>
  );
}

function PaymentRefunds({ orderNumber, payment, items, canRefund }: { orderNumber: string; payment: RefundablePayment; items: RefundItemView[]; canRefund: boolean }) {
  const [open, setOpen] = useState(false);
  const money = (c: number) => formatMoney(c, payment.currency);
  return (
    <div className="px-4 py-3">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-4" aria-label={`Refund position for payment via ${payment.provider}`}>
        <div><dt className="text-fg-muted">Paid</dt><dd className="font-semibold tabular-nums">{money(payment.paidCents)}</dd></div>
        <div><dt className="text-fg-muted">Refunded (confirmed)</dt><dd className="font-semibold tabular-nums">{money(payment.refundedCents)}</dd></div>
        <div><dt className="text-fg-muted">Pending at provider</dt><dd className="font-semibold tabular-nums">{money(payment.pendingCents)}</dd></div>
        <div><dt className="text-fg-muted">Remaining refundable</dt><dd className="font-semibold tabular-nums">{money(payment.refundableCents)}</dd></div>
      </dl>
      {canRefund ? (
        // stay mounted while the dialog is open: a refund that uses up the remainder must still show its outcome message
        payment.refundableCents > 0 || open ? (
          <div className="mt-3">
            <QuietButton onClick={() => setOpen(true)}>Refund…</QuietButton>
            {open && <RefundDialog orderNumber={orderNumber} payment={payment} items={items} onClose={() => setOpen(false)} />}
          </div>
        ) : (
          <p className="mt-3 text-xs text-fg-muted">Nothing remains refundable on this payment.</p>
        )
      ) : (
        <p className="mt-3 text-xs text-fg-muted">Refunds can be processed by a super administrator only.</p>
      )}
    </div>
  );
}

function RefundDialog({ orderNumber, payment, items, onClose }: { orderNumber: string; payment: RefundablePayment; items: RefundItemView[]; onClose: () => void }) {
  const router = useRouter();
  // One key per opened dialog: a double click, or a retry after a lost response, is the same refund and never a second one.
  const key = useRef(`refund-${crypto.randomUUID()}`);
  const [amount, setAmount] = useState("");
  const [scope, setScope] = useState("");
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "warn" | "failed" | "error"; text: string } | null>(null);

  const item = items.find((i) => i.id === scope) ?? null;
  const revealed = item ? item.revealed : items.reduce((n, i) => n + i.revealed, 0);
  const cents = parseMoneyInput(amount);
  const cap = item ? Math.min(item.totalCents, payment.refundableCents) : payment.refundableCents;
  const problem = amount.trim() === "" ? null : cents === null || cents <= 0 ? "Enter an amount such as 49.90." : cents > cap ? `That is more than the ${formatMoney(cap, payment.currency)} that can still be refunded${item ? " for this item" : ""}.` : null;
  const ready = cents !== null && cents > 0 && problem === null && reason.trim().length >= 3 && (revealed === 0 || ack);

  async function submit() {
    if (!ready || cents === null) {
      // Nothing is sent: say what is missing instead of doing nothing.
      const missing: string[] = [];
      if (cents === null || cents <= 0 || problem !== null) missing.push(problem ?? "enter the amount to refund, such as 49.90");
      if (reason.trim().length < 3) missing.push("give a reason of at least 3 characters");
      if (revealed > 0 && !ack) missing.push("tick the acknowledgement about the revealed licence");
      return setResult({ tone: "error", text: `Not sent. Please ${missing.join(", and ")}.` });
    }
    setResult(null);
    setBusy(true);
    const res = await adminCall<{ status: string; failureCode: string | null }>(`/api/admin/payments/${payment.paymentId}/refunds`, {
      method: "POST",
      headers: { "idempotency-key": key.current },
      body: { amountCents: cents, reason: reason.trim(), confirm: true, ...(scope ? { orderItemId: scope } : {}), ...(revealed > 0 ? { revealedAcknowledged: ack } : {}) },
    });
    setBusy(false);
    if (!res.ok) return setResult({ tone: "error", text: res.messages.join(" ") });
    router.refresh();
    const { status, failureCode } = res.data;
    if (status === "failed") setResult({ tone: "failed", text: `The refund was recorded but could not be sent: ${FAILURE_TEXT[failureCode ?? ""] ?? failureCode}. The customer has NOT been refunded. You can retry it from the history below.` });
    else if (status === "succeeded") setResult({ tone: "ok", text: "The payment provider confirmed the refund." });
    else setResult({ tone: "warn", text: "The refund was handed to the payment provider and is processing. It is not complete until the provider confirms it; the order will update then." });
  }

  const finished = result !== null && result.tone !== "error"; // "error" = the request was refused: stay on the form and fix it
  return (
    <ConfirmDialog open title={`Refund order ${orderNumber}?`} confirmLabel={finished ? "Close" : "Refund"} busy={busy} tone="danger" onConfirm={finished ? onClose : () => void submit()} onCancel={onClose}>
      {finished ? (
        <p role={result.tone === "failed" ? "alert" : "status"} className={result.tone === "failed" ? "rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg" : undefined}>{result.text}</p>
      ) : (
        <div className="space-y-3">
          <p>
            Paid {formatMoney(payment.paidCents, payment.currency)} · refunded {formatMoney(payment.refundedCents, payment.currency)} · remaining <strong className="text-fg">{formatMoney(payment.refundableCents, payment.currency)}</strong>.
            The server re-checks this amount and refuses anything above what remains.
          </p>
          <TextInput label="Amount" name="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={problem ?? undefined} hint={`In ${payment.currency}, for example 49.90`} />
          <SelectInput label="Covers" name="scope" value={scope} onChange={(e) => { setScope(e.target.value); setAck(false); }} options={[{ value: "", label: "The order as a whole" }, ...items.map((i) => ({ value: i.id, label: `${i.name} (up to ${formatMoney(i.totalCents, payment.currency)})` }))]} />
          <TextInput label="Reason (kept in the audit log; never type a licence key)" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          {revealed > 0 && (
            <Check label={`${revealed} licence key${revealed === 1 ? " has" : "s have"} already been shown to the customer. I understand refunding it withdraws the key.`} checked={ack} onChange={(e) => setAck(e.target.checked)} hint="The server refuses this unless the revealed-key policy has been enabled." />
          )}
          <p className="text-xs">A refund that covers the whole remaining amount of the order, or a whole item, withdraws its licence keys. A partial amount leaves them as they are.</p>
          {result && <p role="alert" className="rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg">{result.text}</p>}
        </div>
      )}
    </ConfirmDialog>
  );
}

function RetryButton({ refundId }: { refundId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function retry() {
    setBusy(true);
    setError(null);
    const res = await adminCall(`/api/admin/refunds/${refundId}/retry`, { method: "POST", body: { confirm: true, reason: "Retried from the order page" } });
    setBusy(false);
    if (!res.ok) setError(res.messages.join(" "));
    else router.refresh();
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <QuietButton onClick={() => void retry()} disabled={busy}>{busy ? "Sending…" : "Retry"}</QuietButton>
      {error && <span role="alert" className="text-xs text-danger">{error}</span>}
    </span>
  );
}
