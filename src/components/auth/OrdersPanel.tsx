"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "@/lib/auth/client";
import { noLicenceText } from "@/lib/auth/orderText";
import { Notice } from "./fields";

interface OrderRow {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  totalCents: number;
  itemCount: number;
  refund?: { refundedCents: number; pendingCents: number };
  createdAt: string;
}
interface LicenceRow {
  id: string;
  status: "assigned" | "delivered";
  deliveredAt: string | null;
  /** End of the licence term as the supplier confirmed it (ISO, UTC), or null when none is recorded. */
  expiresAt: string | null;
  /** Never shown and past its supplier-confirmed expiry (decided on the server): it cannot be shown; the customer is sent to support. */
  revealBlocked: boolean;
  /** A problem already reported on this key and still open. */
  report?: { ticketNumber: string } | null;
}
interface LicenceItem {
  orderItemId: string;
  productName: string;
  variantLabel: string | null;
  licences: LicenceRow[];
}
interface OrderLicences {
  order: { id: string; orderNumber: string; fulfilmentStatus: string };
  items: LicenceItem[];
}

const money = (cents: number, currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
/** "1 Mar 2027, 00:00 UTC": the supplier's instant, shown in UTC so it never depends on the visitor's clock zone. */
const utcStamp = (iso: string) => `${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso))} UTC`;
const label = (v: string) => v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/**
 * The signed-in customer's orders, each with the licences it holds. Every request is authorised by the server (an order or
 * licence that is not yours answers 404); nothing here decides access. The key is fetched only when the customer asks to see it,
 * is held in this component's memory only, and can be hidden again.
 */
export function OrdersPanel() {
  const [state, setState] = useState<"loading" | "closed" | "empty" | "error" | { orders: OrderRow[] }>("loading");

  useEffect(() => {
    void api<{ orders: OrderRow[] }>("/api/orders").then((res) => {
      if (res.ok) setState(res.data.orders.length ? { orders: res.data.orders } : "empty");
      else setState(res.error.code === "commerce_disabled" ? "closed" : "error");
    });
  }, []);

  return (
    <div className="max-w-3xl space-y-4">
      <h2 className="text-lg font-semibold">Orders</h2>
      {state === "loading" && <p className="text-sm text-fg-muted">Loading…</p>}
      {state === "closed" && <Notice kind="info">Online ordering is not open yet, so there are no orders to show. Orders you place once it opens will be listed here.</Notice>}
      {state === "empty" && <p className="text-sm text-fg-muted">You have not placed any orders.</p>}
      {state === "error" && <Notice kind="error">Your orders could not be loaded. Try again in a moment.</Notice>}
      {typeof state === "object" && (
        <ul className="space-y-3">
          {state.orders.map((o) => (
            <OrderCard key={o.id} order={o} />
          ))}
        </ul>
      )}
    </div>
  );
}

function OrderCard({ order: initial }: { order: OrderRow }) {
  const [order, setOrder] = useState(initial);
  const [licences, setLicences] = useState<"idle" | "loading" | "error" | OrderLicences>("idle");

  const load = useCallback(async () => {
    setLicences("loading");
    const res = await api<OrderLicences>(`/api/orders/${order.id}/licences`);
    setLicences(res.ok ? res.data : "error");
  }, [order.id]);

  return (
    <li className="rounded-store border border-line p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Order {order.orderNumber}</h3>
        <span className="text-xs text-fg-muted">{new Date(order.createdAt).toLocaleDateString("en", { dateStyle: "medium" })}</span>
      </div>
      <p className="mt-1 text-sm text-fg-muted">
        {label(order.status)} · {order.itemCount} item{order.itemCount === 1 ? "" : "s"} · {money(order.totalCents, order.currency)}
      </p>
      {order.status === "pending" && order.paymentStatus === "unpaid" && <CancelOrder order={order} onCancelled={() => setOrder({ ...order, status: "cancelled" })} />}
      {order.status === "cancelled" && <p className="mt-2 text-sm text-fg-muted">This order was cancelled. Nothing was charged.</p>}
      <PaymentNote order={order} />
      <OrderLinks order={order} />
      {licences === "idle" && (
        <button type="button" onClick={() => void load()} className="mt-3 text-sm font-medium text-primary hover:underline">
          View licences
        </button>
      )}
      {licences === "loading" && <p className="mt-3 text-sm text-fg-muted">Loading…</p>}
      {licences === "error" && <Notice kind="error">The licences could not be loaded. Try again in a moment.</Notice>}
      {typeof licences === "object" && <LicenceList data={licences} orderStatus={order.status} />}
    </li>
  );
}

/**
 * Why there is no cancel button, and where a refund stands. Amounts only: nothing here is a provider reference, and a refund
 * is never described as completed until it has been confirmed.
 */
function PaymentNote({ order }: { order: OrderRow }) {
  const refunded = order.refund?.refundedCents ?? 0;
  const pending = order.refund?.pendingCents ?? 0;
  const lines: string[] = [];
  if (order.status === "payment_pending") lines.push("A payment for this order is in progress, so it cannot be cancelled right now.");
  else if (["paid", "processing", "fulfilled", "completed"].includes(order.status) && pending === 0) lines.push("This order has been paid, so it cannot be cancelled. You can request a refund below.");
  if (pending > 0) lines.push(`A refund of ${money(pending, order.currency)} is being processed. We will update this page when it has been confirmed.`);
  if (refunded > 0) lines.push(`${money(refunded, order.currency)} has been refunded to your original payment method.`);
  if (lines.length === 0) return null;
  return (
    <div className="mt-2 space-y-1 text-sm text-fg-muted" role="status">
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );
}

/** Invoice, help and refund request. The server decides what is allowed; these are only the ways in. */
function OrderLinks({ order }: { order: OrderRow }) {
  const paid = ["paid", "partially_refunded", "refunded"].includes(order.paymentStatus);
  const refundable = ["paid", "partially_refunded"].includes(order.paymentStatus) && (order.refund?.pendingCents ?? 0) === 0;
  return (
    <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {paid && <a href={`/api/orders/${order.id}/invoice`} className="font-medium text-primary hover:underline" target="_blank" rel="noopener">Invoice</a>}
      <Link href={`/account/support/new?order=${order.id}`} className="font-medium text-primary hover:underline">Get help</Link>
      {refundable && <Link href={`/account/support/new?order=${order.id}&refund=1`} className="font-medium text-primary hover:underline">Request a refund</Link>}
    </div>
  );
}

/** Cancel is offered only while the order is unpaid. The server re-checks ownership and state; this is only the ask. */
function CancelOrder({ order, onCancelled }: { order: OrderRow; onCancelled: () => void }) {
  const [step, setStep] = useState<"idle" | "confirm" | "busy" | "failed">("idle");
  const [problem, setProblem] = useState<string | null>(null);

  async function cancel() {
    setStep("busy");
    setProblem(null);
    const res = await api<{ already: boolean }>(`/api/orders/${order.id}/cancel`, { method: "POST", body: {} });
    if (res.ok) return onCancelled();
    setStep("failed");
    setProblem(res.status === 429 ? "Too many requests. Wait a moment and try again." : res.status === 409 ? res.error.message || "This order can no longer be cancelled." : "The order could not be cancelled. Try again in a moment.");
  }

  if (step === "idle" || step === "failed") {
    return (
      <div className="mt-3">
        <button type="button" onClick={() => setStep("confirm")} className="text-sm font-medium text-danger hover:underline">
          Cancel order
        </button>
        {problem && <p role="alert" className="mt-1 text-xs font-medium text-danger">{problem}</p>}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Confirm cancellation" className="mt-3 rounded-store-sm bg-surface-muted px-3 py-2 text-sm">
      <p>Cancel order {order.orderNumber}? You have not paid, so nothing is charged. The reserved licences are released and this cannot be undone.</p>
      <div className="mt-2 flex gap-3">
        <button type="button" disabled={step === "busy"} onClick={() => void cancel()} className="font-medium text-danger hover:underline disabled:opacity-60">
          {step === "busy" ? "Cancelling…" : "Yes, cancel order"}
        </button>
        <button type="button" disabled={step === "busy"} onClick={() => setStep("idle")} className="font-medium text-primary hover:underline disabled:opacity-60">
          Keep order
        </button>
      </div>
    </div>
  );
}

function LicenceList({ data, orderStatus }: { data: OrderLicences; orderStatus: string }) {
  const any = data.items.some((i) => i.licences.length > 0);
  if (!any) return <p className="mt-3 text-sm text-fg-muted">{noLicenceText(orderStatus, data.order.fulfilmentStatus)}</p>;
  return (
    <div className="mt-3 space-y-3">
      {data.items.map((item) => (
        <div key={item.orderItemId}>
          <p className="text-sm font-medium">
            {item.productName}
            {item.variantLabel ? ` (${item.variantLabel})` : ""}
          </p>
          <ul className="mt-1 space-y-2">
            {item.licences.map((l, i) => (
              <LicenceLine key={l.id} orderId={data.order.id} licence={l} index={i + 1} total={item.licences.length} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function LicenceLine({ orderId, licence, index, total }: { orderId: string; licence: LicenceRow; index: number; total: number }) {
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // showing the key delivers it; reflect that now instead of waiting for a reload
  const [delivered, setDelivered] = useState(licence.status === "delivered");
  // true from the server's own clock, or learned when a reveal is refused because the term ended while this page was open
  const [blocked, setBlocked] = useState(licence.revealBlocked);
  // the moment this list was shown, compared with the supplier's expiry instant (both UTC); read once so rendering stays pure
  const [shownAt] = useState(() => Date.now());

  async function reveal() {
    setBusy(true);
    setProblem(null);
    const res = await api<{ licenceKey: string }>(`/api/orders/${orderId}/licences/${licence.id}/reveal`, { method: "POST", body: {} });
    setBusy(false);
    if (res.ok) {
      setKey(res.data.licenceKey);
      setDelivered(true);
    }
    else if (res.status === 409 && res.error?.code === "licence_expired") setBlocked(true);
    else setProblem(res.status === 429 ? "Too many requests. Wait a moment and try again." : "The licence could not be shown. Try again in a moment.");
  }

  async function copy() {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setProblem("Copying is not available here. Select the key and copy it.");
    }
  }

  return (
    <li className="rounded-store-sm bg-surface-muted px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-fg-muted">
          {total > 1 ? `Licence ${index} of ${total}` : "Licence"} · {delivered ? "Delivered" : "Ready"}
          {licence.expiresAt && (
            <>
              {" · "}
              {new Date(licence.expiresAt).getTime() <= shownAt ? <strong className="font-semibold text-danger">Expired {utcStamp(licence.expiresAt)}</strong> : <span>Valid until {utcStamp(licence.expiresAt)}</span>}
            </>
          )}
        </span>
        <span className="flex gap-3">
          {blocked ? null : key === null ? (
            <button type="button" disabled={busy} onClick={() => void reveal()} className="font-medium text-primary hover:underline disabled:opacity-60">
              {busy ? "Loading…" : "Show licence key"}
            </button>
          ) : (
            <>
              <button type="button" onClick={() => void copy()} className="font-medium text-primary hover:underline">
                {copied ? "Copied" : "Copy"}
              </button>
              <button type="button" onClick={() => setKey(null)} className="font-medium text-primary hover:underline">
                Hide
              </button>
            </>
          )}
        </span>
      </div>
      {blocked && (
        <div role="alert" className="mt-2 rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-fg">
          <p className="font-semibold">This licence key has expired and cannot be shown.</p>
          <p className="mt-1">
            Its term, as confirmed by our supplier{licence.expiresAt ? ` (ended ${utcStamp(licence.expiresAt)})` : ""}, ended before the key was first shown, so it would no longer activate. This is not your fault. Please ask support below:
            we will look into a replacement or a refund. Keys you have already been shown are not affected.
          </p>
        </div>
      )}
      {key !== null && <p className="mt-2 break-all font-mono text-[13px] text-fg select-all">{key}</p>}
      {problem && (
        <p role="alert" className="mt-1 text-xs font-medium text-danger">
          {problem}
        </p>
      )}
      {(delivered || blocked) && <ReportKey orderId={orderId} licenceId={licence.id} existing={licence.report?.ticketNumber ?? null} expired={blocked && !delivered} />}
    </li>
  );
}

/**
 * "This key does not work": only offered for a key the customer has been shown (the server refuses otherwise). It opens a support request that
 * an administrator decides: the key may be replaced, or withdrawn, or left as it is. The report changes nothing by itself.
 */
function ReportKey({ orderId, licenceId, existing, expired = false }: { orderId: string; licenceId: string; existing: string | null; expired?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(expired ? "My licence key has expired and cannot be shown." : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(existing);
  const tooShort = text.trim().length < 10;

  async function submit() {
    if (tooShort) return setError("Please describe the problem in at least 10 characters (for example the error the software shows).");
    setBusy(true);
    setError(null);
    const res = await api<{ ticket: { number: string } }>(`/api/orders/${orderId}/licences/${licenceId}/report`, { method: "POST", body: { description: text.trim() } });
    setBusy(false);
    if (res.ok) {
      setTicket(res.data.ticket.number);
      setOpen(false);
    } else setError(res.status === 429 ? "Too many requests. Wait a while and try again." : errorText(res.error, res.status).join(" ") || "The report could not be sent. Try again in a moment.");
  }

  if (ticket) {
    return (
      <p className="mt-2 text-xs text-fg-muted">
        Problem reported ({ticket}). We will answer in <Link href="/account/support" className="font-medium text-primary hover:underline">your support requests</Link>.
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-2 text-xs font-medium text-primary hover:underline">
        {expired ? "Contact support about this expired key" : "This key does not work"}
      </button>
    );
  }
  return (
    <div className="mt-2 space-y-2">
      <label className="block text-xs text-fg-muted">
        {expired ? "Anything you would like us to know? Please do not type any key here." : "What happens when you try the key? Please do not type the key itself here."}
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={2000} className="mt-1 w-full rounded-store-sm border border-line bg-surface px-2 py-1 text-sm text-fg" />
      </label>
      {error && <p role="alert" className="text-xs font-medium text-danger">{error}</p>}
      <div className="flex gap-3 text-xs">
        <button type="button" disabled={busy} onClick={() => void submit()} className="font-medium text-primary hover:underline disabled:opacity-60">{busy ? "Sending…" : "Send report"}</button>
        <button type="button" onClick={() => setOpen(false)} className="font-medium text-fg-muted hover:underline">Cancel</button>
      </div>
    </div>
  );
}
