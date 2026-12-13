"use client";

// PayPal's Smart Payment Buttons (JavaScript SDK). The SDK is loaded from PayPal (it must not be bundled or self-hosted) only on the
// checkout page, only when PayPal is offered, and the Content-Security-Policy allows PayPal's origins on that page alone.
//
// Trust: everything here is a convenience for the customer. The PayPal order is created by OUR server (createOrder asks /api/payments), and
// the money is taken by OUR server (onApprove asks /api/payments/capture, which captures at PayPal and applies PayPal's answer). Nothing
// the SDK reports to this page ever marks an order paid or releases a licence key.

import { useEffect, useRef, useState } from "react";

type Actions = { resolve: () => Promise<void>; reject: () => Promise<void>; restart?: () => Promise<void> };
interface PayPalNamespace {
  Buttons: (opts: {
    style?: Record<string, unknown>;
    onClick?: (data: unknown, actions: Actions) => Promise<void> | void;
    createOrder: () => Promise<string>;
    onApprove: (data: { orderID?: string }, actions: Actions) => Promise<void>;
    onCancel?: (data: { orderID?: string }) => void;
    onError?: (err: unknown) => void;
  }) => { render: (el: HTMLElement) => Promise<void>; close?: () => Promise<void>; isEligible?: () => boolean };
}

declare global {
  interface Window {
    paypal?: PayPalNamespace;
  }
}

/** One SDK script per page; a different client id or currency replaces it. */
function loadSdk(clientId: string, currency: string): Promise<PayPalNamespace> {
  const src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=${encodeURIComponent(currency)}&intent=capture&commit=true&components=buttons`;
  const existing = document.querySelector<HTMLScriptElement>("script[data-paypal-sdk]");
  if (existing && existing.src === src && window.paypal) return Promise.resolve(window.paypal);
  existing?.remove();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.dataset.paypalSdk = "1";
    const timer = setTimeout(() => reject(new Error("timeout")), 15_000);
    s.onload = () => {
      clearTimeout(timer);
      if (window.paypal) resolve(window.paypal);
      else reject(new Error("sdk_missing"));
    };
    s.onerror = () => {
      clearTimeout(timer);
      reject(new Error("load_failed"));
    };
    document.head.appendChild(s);
  });
}

export interface PayPalButtonsProps {
  clientId: string;
  currency: string;
  /** Read at the moment the customer clicks: may PayPal open (form complete, consents ticked)? Return false after showing why. */
  canStart: () => boolean;
  /** Places the order and starts the payment on OUR server; resolves to PayPal's order id. Throws (with a customer-readable message) on refusal. */
  createOrder: () => Promise<string>;
  /** The customer approved in PayPal: ask our server to capture. "restart" = PayPal declined the funding source, let them choose another. */
  onApprove: () => Promise<"done" | "restart">;
  /** The customer closed PayPal without paying. */
  onCancel: () => void;
  onError: (message: string) => void;
  /** The SDK could not be loaded (blocked, offline): the checkout falls back to PayPal's own page (redirect). */
  onUnavailable: () => void;
}

export function PayPalButtons(props: PayPalButtonsProps) {
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props; // the SDK's callbacks always reach the current form state
  });
  const sdkKey = `${props.clientId}:${props.currency}`;
  /** Which SDK configuration the buttons were last rendered (or failed) for; anything else is still loading. */
  const [rendered, setRendered] = useState<{ key: string; ok: boolean } | null>(null);
  const loading = rendered?.key !== sdkKey;

  useEffect(() => {
    let live = true;
    let instance: ReturnType<PayPalNamespace["Buttons"]> | null = null;
    loadSdk(props.clientId, props.currency)
      .then(async (paypal) => {
        if (!live || !container.current) return;
        container.current.innerHTML = "";
        instance = paypal.Buttons({
          style: { layout: "vertical", label: "paypal", shape: "rect", height: 44 },
          onClick: (_data, actions) => (latest.current.canStart() ? actions.resolve() : actions.reject()),
          createOrder: async () => {
            try {
              return await latest.current.createOrder();
            } catch (e) {
              latest.current.onError(e instanceof Error ? e.message : "PayPal could not be opened. Please try again.");
              throw e;
            }
          },
          onApprove: async (_data, actions) => {
            const r = await latest.current.onApprove();
            if (r === "restart" && actions.restart) await actions.restart();
          },
          onCancel: () => latest.current.onCancel(),
          onError: () => latest.current.onError("PayPal could not complete the payment. Nothing was charged. Please try again or choose another payment method."),
        });
        if (instance.isEligible && !instance.isEligible()) throw new Error("not_eligible");
        await instance.render(container.current);
        if (live) setRendered({ key: sdkKey, ok: true });
      })
      .catch(() => {
        if (!live) return;
        setRendered({ key: sdkKey, ok: false });
        latest.current.onUnavailable();
      });
    return () => {
      live = false;
      void instance?.close?.().catch(() => undefined);
    };
  }, [props.clientId, props.currency, sdkKey]);

  return (
    <div>
      {loading && <div className="h-11 animate-pulse rounded-store-sm bg-surface-muted" aria-hidden />}
      <div ref={container} aria-label="Pay with PayPal" />
    </div>
  );
}
