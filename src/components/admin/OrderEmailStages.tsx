"use client";

import { useState } from "react";
import { adminCall } from "@/lib/admin/client";
import { ConfirmAction } from "./FormKit";

/** One customer-email stage of an order, serialised by the order page (dates as ISO strings). Never carries the recipient, body or error text. */
export interface EmailStageView {
  template: "payment_received" | "welcome" | "licence_ready" | "team_new_order" | "order_fulfilled";
  label: string;
  status: "not_sent" | "pending" | "sending" | "sent" | "dead";
  outboxId: string | null;
  attempts: number;
  queuedAt: string | null;
  sentAt: string | null;
}

const STATUS_TEXT: Record<EmailStageView["status"], string> = {
  not_sent: "Not sent",
  pending: "Queued (will be sent shortly; retried automatically if the mail provider fails)",
  sending: "Sending now",
  sent: "Sent",
  dead: "Failed after the maximum number of attempts",
};

const when = (iso: string | null) => (iso ? iso.replace("T", " ").slice(0, 16) + " UTC" : "");

/**
 * The customer emails of a paid order, one row per stage, each with its own status. "Send welcome email" is the team's own step: it sends
 * nothing about a licence and assigns no key (the key is chosen and approved separately). A stage that failed for good is sent again with
 * its own retry; the server records who did it, and never sends a stage twice.
 */
export function OrderEmailStages({ orderId, orderNumber, stages, canSend, canRetry }: { orderId: string; orderNumber: string; stages: EmailStageView[]; canSend: boolean; canRetry: boolean }) {
  const [reason, setReason] = useState("Order reviewed");
  const welcome = stages.find((s) => s.template === "welcome");
  return (
    <section aria-labelledby="email-stages-h" className="rounded-store-sm border border-line p-3">
      <h2 id="email-stages-h" className="text-sm font-semibold text-fg">Customer emails</h2>
      <ul className="mt-2 space-y-2">
        {stages.map((s) => (
          <li key={s.template} className="text-[13px]">
            <span className="font-medium text-fg">{s.label}</span>
            <span className={s.status === "dead" ? "ml-2 text-danger" : "ml-2 text-fg-muted"}>{STATUS_TEXT[s.status]}</span>
            {s.queuedAt && <span className="ml-2 text-[11px] text-fg-muted">queued {when(s.queuedAt)}</span>}
            {s.sentAt && <span className="ml-2 text-[11px] text-fg-muted">sent {when(s.sentAt)}</span>}
            {s.attempts > 0 && s.status !== "sent" && <span className="ml-2 text-[11px] text-fg-muted">{s.attempts} attempt{s.attempts === 1 ? "" : "s"}</span>}
            {s.status === "dead" && s.outboxId && canRetry && (
              <span className="ml-2">
                <ConfirmAction
                  label="Send again"
                  title={`Send the ${s.label.toLowerCase()} again?`}
                  confirmLabel="Send again"
                  request={() => adminCall(`/api/admin/email-outbox/${s.outboxId}/retry`, { method: "POST", body: { confirm: true, reason } })}
                  saved="Queued for one more attempt and recorded in the audit log."
                >
                  <p>The message is tried once more now. If it fails again it stays failed and you will see it here and under Exceptions.</p>
                </ConfirmAction>
              </span>
            )}
          </li>
        ))}
      </ul>
      {welcome?.status === "not_sent" && canSend && (
        <div className="mt-3">
          <ConfirmAction
            label="Send welcome email"
            title={`Send the welcome email for order ${orderNumber}?`}
            confirmLabel="Send welcome email"
            request={() => adminCall(`/api/admin/orders/${orderId}/welcome-email`, { method: "POST", body: { confirm: true, reason } })}
            saved="Welcome email queued and recorded in the audit log."
          >
            <p>The customer receives a personal welcome from the team. It does not contain a licence and does not assign one: you choose and approve the key separately.</p>
            <label className="mt-3 block text-[11px] font-medium text-fg-muted">
              Reason (kept in the audit log)
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg" />
            </label>
          </ConfirmAction>
        </div>
      )}
    </section>
  );
}
