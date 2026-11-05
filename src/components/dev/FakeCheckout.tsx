"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/auth/client";

/** Only same-site return addresses are followed, so a crafted link cannot send the browser elsewhere. */
function sameSite(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, window.location.origin);
    return u.origin === window.location.origin ? `${u.pathname}${u.search}` : null;
  } catch {
    return null;
  }
}

/** The fake provider's payment page (development only). It moves no money and talks to no provider. */
export function FakeCheckout() {
  const params = useSearchParams();
  const payment = params.get("payment") ?? "";
  const order = params.get("order") ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const report = async (outcome: "paid" | "failed") => {
    setBusy(true);
    setError(null);
    const res = await api("/api/dev/fake-payment", { method: "POST", body: { providerPaymentId: payment, outcome } });
    const to = sameSite(params.get("success"));
    if (!res.ok || !to) {
      setBusy(false);
      setError("The fake provider could not record that outcome.");
      return;
    }
    window.location.assign(to);
  };
  const cancel = () => {
    const to = sameSite(params.get("cancel"));
    if (to) window.location.assign(to);
  };

  return (
    <main className="store-container max-w-md py-16">
      <p className="rounded-store-sm border border-dashed border-warning px-3 py-2 text-xs text-warning">Development only. This stands in for a payment provider&rsquo;s hosted page. No money moves.</p>
      <h1 className="mt-6 text-2xl font-semibold tracking-tight">Pay for order {order}</h1>
      <div className="mt-6 grid gap-3">
        <button type="button" disabled={busy} onClick={() => void report("paid")} className="h-11 rounded-store-sm bg-action px-4 font-semibold text-on-action disabled:opacity-50">
          Pay successfully
        </button>
        <button type="button" disabled={busy} onClick={() => void report("failed")} className="h-11 rounded-store-sm border border-line-strong px-4 font-semibold disabled:opacity-50">
          Simulate a declined card
        </button>
        <button type="button" disabled={busy} onClick={cancel} className="h-11 rounded-store-sm px-4 text-sm underline disabled:opacity-50">
          Cancel and go back to the shop
        </button>
      </div>
      {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
    </main>
  );
}
