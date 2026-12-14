"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Notice } from "@/components/auth/fields";
import { Button, ButtonLink } from "@/components/ui/Button";
import { api } from "@/lib/auth/client";
import { cx } from "@/lib/cx";
import { STORE_CURRENCY } from "@/lib/currency";

// The signed-in customer's support requests. Every request goes to /api/support, which answers only for the caller's own tickets and
// orders; nothing here decides access.

interface TicketSummary {
  id: string;
  number: string;
  subject: string;
  category: string;
  status: "open" | "answered" | "closed";
  order: { id: string; orderNumber: string } | null;
  refundRequest: { status: string } | null;
  /** Set when this request is a report that a licence key does not work. */
  licenceReport?: { status: string } | null;
  lastActivityAt: string;
  createdAt: string;
}
interface Message {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
}
interface TicketDetail extends TicketSummary {
  messages: Message[];
  refundRequestDetail: { status: string; reason: string; orderItem: { productName: string } | null; decisionNote: string | null; refund: { status: string; amountCents: number; currency: string } | null } | null;
}

const CATEGORIES: { value: string; label: string }[] = [
  { value: "order", label: "An order" },
  { value: "licence_key", label: "A licence key (activation, not working)" },
  { value: "billing", label: "Billing or invoice" },
  { value: "account", label: "My account" },
  { value: "other", label: "Something else" },
];
const REFUND_REASONS: { value: string; label: string }[] = [
  { value: "key_not_working", label: "The licence key does not work" },
  { value: "wrong_product", label: "I bought the wrong product or edition" },
  { value: "duplicate_purchase", label: "I bought it twice by mistake" },
  { value: "not_delivered", label: "I did not receive my licence" },
  { value: "changed_mind", label: "I changed my mind" },
  { value: "other", label: "Another reason" },
];
const STATUS_TEXT: Record<TicketSummary["status"], string> = { open: "Waiting for support", answered: "Support replied", closed: "Closed" };
const REFUND_TEXT: Record<string, string> = { pending: "Refund request under review", approved: "Refund approved", declined: "Refund declined", withdrawn: "Refund request withdrawn" };
const KEY_REPORT_TEXT: Record<string, string> = {
  open: "Your licence key report is waiting for our team. Nothing about your key has changed yet.",
  replaced: "Your licence key was replaced. Open the order in your account to show the new key; the old key no longer works.",
  invalidated: "Your licence key was withdrawn because it does not work.",
  declined: "We looked at your licence key report and left the key as it was. Our reply is below.",
  withdrawn: "You withdrew this licence key report.",
};

const when = (iso: string) => new Date(iso).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
const money = (cents: number, currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
const selectClass = "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary/40";
const areaClass = "w-full rounded-store-sm border border-line-strong bg-surface px-3 py-2 text-sm text-fg focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary/40";

function StatusPill({ status }: { status: TicketSummary["status"] }) {
  return <span className={cx("rounded-full px-2 py-0.5 text-xs font-medium", status === "answered" ? "bg-action-soft text-action-ink" : status === "open" ? "bg-surface-muted text-fg-muted" : "bg-surface-muted text-fg-subtle")}>{STATUS_TEXT[status]}</span>;
}

export function SupportList() {
  const [state, setState] = useState<"loading" | "error" | TicketSummary[]>("loading");
  useEffect(() => {
    void api<{ tickets: TicketSummary[] }>("/api/support/tickets").then((res) => setState(res.ok ? res.data.tickets : "error"));
  }, []);
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Support</h2>
        <ButtonLink href="/account/support/new">New request</ButtonLink>
      </div>
      <p className="text-sm text-fg-muted">Questions about an order or a licence key, refund requests, and anything else. We answer here and let you know by email.</p>
      {state === "loading" && <p className="text-sm text-fg-muted">Loading…</p>}
      {state === "error" && <Notice kind="error">Your support requests could not be loaded. Try again in a moment.</Notice>}
      {Array.isArray(state) && state.length === 0 && <p className="rounded-store border border-dashed border-line-strong px-4 py-8 text-center text-sm text-fg-muted">You have no support requests.</p>}
      {Array.isArray(state) && state.length > 0 && (
        <ul className="divide-y divide-line rounded-store border border-line">
          {state.map((t) => (
            <li key={t.id}>
              <Link href={`/account/support/ticket?id=${encodeURIComponent(t.id)}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-surface-muted">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.subject}</p>
                  <p className="text-xs text-fg-muted">
                    <span className="font-mono">{t.number}</span>
                    {t.order && <> · order <span className="font-mono">{t.order.orderNumber}</span></>}
                    {t.refundRequest && <> · {REFUND_TEXT[t.refundRequest.status] ?? t.refundRequest.status}</>}
                    {" · "}
                    {when(t.lastActivityAt)}
                  </p>
                </div>
                <StatusPill status={t.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface OrderOption {
  id: string;
  orderNumber: string;
  paymentStatus: string;
}
interface OrderItem {
  id: string;
  productName: string;
  variantLabel: string | null;
  totalCents: number;
}

export function NewTicketForm() {
  const search = useSearchParams();
  const router = useRouter();
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [orderId, setOrderId] = useState(search.get("order") ?? "");
  // "Request a quotation" on a product that cannot be ordered online opens this form with the product named (the team prices it by hand).
  const quote = (search.get("quote") ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 100);
  const quoteRef = (search.get("ref") ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  const [wantsRefund, setWantsRefund] = useState(search.get("refund") === "1");
  const [items, setItems] = useState<OrderItem[]>([]);
  const [currency, setCurrency] = useState<string>(STORE_CURRENCY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ orders: OrderOption[] }>("/api/orders").then((res) => {
      if (res.ok) setOrders(res.data.orders);
    });
  }, []);
  useEffect(() => {
    if (!orderId) return;
    let live = true;
    void api<{ order: { currency: string; items: OrderItem[] } }>(`/api/orders/${encodeURIComponent(orderId)}`).then((res) => {
      if (!live || !res.ok) return;
      setItems(res.data.order.items);
      setCurrency(res.data.order.currency);
    });
    return () => {
      live = false;
    };
  }, [orderId]);

  const selected = orders.find((o) => o.id === orderId);
  const refundable = selected ? ["paid", "partially_refunded"].includes(selected.paymentStatus) : false;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    const refund = wantsRefund && refundable ? { orderItemId: String(f.get("orderItemId") ?? "") || null, reason: String(f.get("reason")) } : null;
    const res = await api<{ ticket: { id: string } }>("/api/support/tickets", {
      method: "POST",
      body: { subject: String(f.get("subject") ?? ""), category: refund ? "refund" : String(f.get("category")), message: String(f.get("message") ?? ""), orderId: orderId || null, ...(refund ? { refund } : {}) },
    });
    setBusy(false);
    if (res.ok) return router.push(`/account/support/ticket?id=${encodeURIComponent(res.data.ticket.id)}`);
    setError(res.error.message ?? (res.status === 429 ? "Too many requests. Please wait a while and try again." : res.error.details?.join(" ") ?? "Your request could not be sent. Check the form and try again."));
  }

  return (
    <form onSubmit={submit} className="max-w-2xl space-y-5">
      <div>
        <Link href="/account/support" className="text-sm text-fg-muted hover:underline">← Support</Link>
        <h2 className="mt-1 text-lg font-semibold">New support request</h2>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="order" className="mb-1 block text-sm font-medium">About an order (optional)</label>
          <select id="order" className={selectClass} value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            <option value="">No specific order</option>
            {orders.map((o) => <option key={o.id} value={o.id}>{o.orderNumber}</option>)}
          </select>
        </div>
        {!wantsRefund && (
          <div>
            <label htmlFor="category" className="mb-1 block text-sm font-medium">Topic</label>
            <select id="category" name="category" className={selectClass} defaultValue={orderId ? "order" : "other"}>
              {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </div>
        )}
      </div>

      {refundable && (
        <fieldset className="space-y-3 rounded-store border border-line px-4 py-3">
          <legend className="px-1 text-sm font-medium">Refund</legend>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={wantsRefund} onChange={(e) => setWantsRefund(e.target.checked)} className="mt-0.5 size-4" />
            <span>I would like a refund for this order</span>
          </label>
          {wantsRefund && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="orderItemId" className="mb-1 block text-sm font-medium">What should be refunded</label>
                <select id="orderItemId" name="orderItemId" className={selectClass} defaultValue="">
                  <option value="">The whole order</option>
                  {(orderId ? items : []).map((i) => <option key={i.id} value={i.id}>{i.productName}{i.variantLabel ? ` (${i.variantLabel})` : ""} · {money(i.totalCents, currency)}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="reason" className="mb-1 block text-sm font-medium">Reason</label>
                <select id="reason" name="reason" className={selectClass} required defaultValue="key_not_working">
                  {REFUND_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </div>
              <p className="text-xs text-fg-muted sm:col-span-2">Each request is reviewed by our team against the refund policy in the Terms of Sale. A licence key you have already viewed may not be refundable.</p>
            </div>
          )}
        </fieldset>
      )}

      <div>
        <label htmlFor="subject" className="mb-1 block text-sm font-medium">Subject</label>
        <input id="subject" name="subject" required minLength={3} maxLength={150} className={cx(areaClass, "h-10")} defaultValue={wantsRefund && selected ? `Refund request for order ${selected.orderNumber}` : quote ? `Quotation request: ${quote}` : ""} key={wantsRefund ? "r" : "n"} />
      </div>
      <div>
        <label htmlFor="message" className="mb-1 block text-sm font-medium">Message</label>
        <textarea id="message" name="message" required minLength={10} maxLength={5000} rows={7} className={areaClass} aria-describedby="message-hint" defaultValue={quote ? `I would like a quotation for ${quote}${quoteRef ? ` (product reference: ${quoteRef})` : ""}.\nQuantity: \nTerm / licence details: \nCompany name: ` : undefined} />
        <p id="message-hint" className="mt-1 text-xs text-fg-muted">Describe what happened. Never paste a full licence key or a password here.</p>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <Button type="submit" disabled={busy} aria-busy={busy}>{busy ? "Sending…" : wantsRefund && refundable ? "Send refund request" : "Send request"}</Button>
    </form>
  );
}

export function TicketThread({ id }: { id: string }) {
  const [state, setState] = useState<"loading" | "missing" | "error" | TicketDetail>("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState("");

  // bumping the version re-reads the ticket (after a reply or close)
  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let live = true;
    void api<{ ticket: TicketDetail }>(`/api/support/tickets/${encodeURIComponent(id)}`).then((res) => {
      if (live) setState(res.ok ? res.data.ticket : res.status === 404 ? "missing" : "error");
    });
    return () => {
      live = false;
    };
  }, [id, version]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    setError(null);
    const res = await api(`/api/support/tickets/${encodeURIComponent(id)}/messages`, { method: "POST", body: { body: reply } });
    setBusy(false);
    if (!res.ok) return setError(res.error.message ?? "Your reply could not be sent. Try again in a moment.");
    setReply("");
    load();
  }
  async function close() {
    setBusy(true);
    await api(`/api/support/tickets/${encodeURIComponent(id)}/close`, { method: "POST", body: {} });
    setBusy(false);
    load();
  }

  if (state === "loading") return <p className="text-sm text-fg-muted">Loading…</p>;
  if (state === "missing") return <Notice kind="error">This support request was not found.</Notice>;
  if (state === "error") return <Notice kind="error">This support request could not be loaded. Try again in a moment.</Notice>;
  const t = state;
  const rr = t.refundRequestDetail;
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <Link href="/account/support" className="text-sm text-fg-muted hover:underline">← Support</Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t.subject}</h2>
          <StatusPill status={t.status} />
        </div>
        <p className="text-xs text-fg-muted"><span className="font-mono">{t.number}</span>{t.order && <> · order <span className="font-mono">{t.order.orderNumber}</span></>} · opened {when(t.createdAt)}</p>
      </div>
      {t.licenceReport && (
        <div role="status" className="rounded-store border border-line bg-surface-muted px-4 py-3 text-sm">
          <p className="font-medium">{KEY_REPORT_TEXT[t.licenceReport.status] ?? t.licenceReport.status}</p>
          {t.order && ["replaced", "invalidated"].includes(t.licenceReport.status) && <p className="mt-1"><Link href="/account/orders" className="underline">Go to your orders</Link></p>}
        </div>
      )}
      {rr && (
        <div role="status" className="rounded-store border border-line bg-surface-muted px-4 py-3 text-sm">
          <p className="font-medium">{REFUND_TEXT[rr.status] ?? rr.status}{rr.orderItem ? ` · ${rr.orderItem.productName}` : " · whole order"}</p>
          {rr.refund && <p className="mt-1 text-fg-muted">{money(rr.refund.amountCents, rr.refund.currency)} · {rr.refund.status === "succeeded" ? "refunded to your original payment method" : "sent to the payment provider, waiting for confirmation"}</p>}
        </div>
      )}
      <ol className="space-y-3">
        {t.messages.map((m) => (
          <li key={m.id} className={cx("rounded-store border px-4 py-3", m.author === "staff" ? "border-action/30 bg-action-soft/40" : "border-line bg-surface")}>
            <p className="text-xs text-fg-muted"><span className="font-medium text-fg">{m.author === "staff" ? "Tresbizz support" : "You"}</span> · {when(m.createdAt)}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.body}</p>
          </li>
        ))}
      </ol>
      {t.status !== "closed" ? (
        <form onSubmit={send} className="space-y-3">
          <label htmlFor="reply" className="block text-sm font-medium">Reply</label>
          <textarea id="reply" value={reply} onChange={(e) => setReply(e.target.value)} rows={4} maxLength={5000} className={areaClass} />
          {error && <Notice kind="error">{error}</Notice>}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={busy || !reply.trim()}>{busy ? "Sending…" : "Send reply"}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void close()}>{rr?.status === "pending" ? "Close and withdraw refund request" : t.licenceReport?.status === "open" ? "Close and withdraw key report" : "Close request"}</Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-fg-muted">This request is closed. <Link href="/account/support/new" className="underline">Open a new one</Link> if you still need help.</p>
      )}
    </div>
  );
}

/** The ticket page: the id comes from the address on the client, so the page itself stays static. */
export function TicketThreadRoute() {
  const id = useSearchParams().get("id");
  return id ? <TicketThread id={id} /> : <Notice kind="error">This support request was not found.</Notice>;
}
