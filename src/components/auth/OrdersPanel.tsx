"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/auth/client";
import { noLicenceText } from "@/lib/auth/orderText";
import { Notice } from "./fields";

interface OrderRow {
  id: string;
  orderNumber: string;
  status: string;
  currency: string;
  totalCents: number;
  itemCount: number;
  createdAt: string;
}
interface LicenceRow {
  id: string;
  status: "assigned" | "delivered";
  deliveredAt: string | null;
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

function OrderCard({ order }: { order: OrderRow }) {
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

  async function reveal() {
    setBusy(true);
    setProblem(null);
    const res = await api<{ licenceKey: string }>(`/api/orders/${orderId}/licences/${licence.id}/reveal`, { method: "POST", body: {} });
    setBusy(false);
    if (res.ok) {
      setKey(res.data.licenceKey);
      setDelivered(true);
    }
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
        </span>
        <span className="flex gap-3">
          {key === null ? (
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
      {key !== null && <p className="mt-2 break-all font-mono text-[13px] text-fg select-all">{key}</p>}
      {problem && (
        <p role="alert" className="mt-1 text-xs font-medium text-danger">
          {problem}
        </p>
      )}
    </li>
  );
}
