"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/auth/client";
import { Notice } from "./fields";

/** Lists the signed-in customer's orders. While ordering is closed the API answers 503, and no order can exist. */
export function OrdersPanel() {
  const [state, setState] = useState<"loading" | "closed" | "empty" | "error" | { count: number }>("loading");

  useEffect(() => {
    void api<{ orders: unknown[] }>("/api/orders").then((res) => {
      if (res.ok) setState(res.data.orders.length ? { count: res.data.orders.length } : "empty");
      else setState(res.error.code === "commerce_disabled" ? "closed" : "error");
    });
  }, []);

  return (
    <div className="max-w-2xl space-y-4">
      <h2 className="text-lg font-semibold">Orders</h2>
      {state === "loading" && <p className="text-sm text-fg-muted">Loading…</p>}
      {state === "closed" && <Notice kind="info">Online ordering is not open yet, so there are no orders to show. Orders you place once it opens will be listed here.</Notice>}
      {state === "empty" && <p className="text-sm text-fg-muted">You have not placed any orders.</p>}
      {state === "error" && <Notice kind="error">Your orders could not be loaded. Try again in a moment.</Notice>}
      {typeof state === "object" && <p className="text-sm">You have {state.count} orders.</p>}
    </div>
  );
}
