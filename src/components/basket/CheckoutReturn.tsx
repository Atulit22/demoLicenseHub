"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { Button, ButtonLink } from "@/components/ui/Button";
import { capturePayment, checkoutErrorText, getOrder, restoreBasket, returnOutcome, RETURN_GIVE_UP_MS, RETURN_POLL_MS, type OrderView, type ReturnOutcome } from "@/lib/checkout/checkout";
import { formatPrice } from "@/lib/format";
import { useBasket } from "./BasketProvider";

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Where the customer lands after the payment page. The order's real state is on the server; this page asks for it every couple of
 * seconds (a payment result can arrive a moment after the redirect) and says what it means. It never trusts the address: coming back
 * with ?order=... proves nothing, the server's answer does.
 */
export function CheckoutReturn() {
  const params = useSearchParams();
  const orderId = params.get("order") ?? "";
  // PayPal sends the buyer back with ?token=<PayPal order>&PayerID=... after they APPROVED. Approval is not payment: our server must capture.
  // The parameters only tell this page to ask; which payment is captured, and whether it was, is decided by the server and PayPal.
  const approvedAtProvider = params.has("PayerID") || params.has("token");
  const captureAsked = useRef(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const { status: authStatus, customer } = useAuth();
  const router = useRouter();
  const { refreshCart } = useBasket();
  const [order, setOrder] = useState<OrderView | null>(null);
  const [gone, setGone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const started = useRef(0);

  const valid = ID_RE.test(orderId);
  const outcome: ReturnOutcome | null = order ? returnOutcome(order) : null;
  const settled = outcome === "licence_ready" || outcome === "payment_failed" || outcome === "fulfilment_problem";

  useEffect(() => {
    if (!valid || authStatus !== "ready" || !customer || settled || gone) return;
    started.current ||= Date.now();
    let live = true;
    if (approvedAtProvider && !captureAsked.current) {
      captureAsked.current = true;
      void capturePayment(orderId).then((res) => {
        // An unknown outcome is left to the polling below (and to PayPal's webhook); a clear refusal is shown.
        if (live && !res.ok && (res.error.code === "payment_declined" || res.error.code === "payment_not_capturable")) setCaptureError(checkoutErrorText(res.error.code, res.status, res.error.message));
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const res = await getOrder(orderId);
      if (!live) return;
      if (res.ok) setOrder(res.data.order);
      else if (res.status === 404) return setGone(true);
      if (Date.now() - started.current > RETURN_GIVE_UP_MS) return setTimedOut(true);
      timer = setTimeout(() => void tick(), RETURN_POLL_MS);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [valid, orderId, authStatus, customer, settled, gone, approvedAtProvider]);

  const tryAgain = async () => {
    setRetrying(true);
    await restoreBasket(orderId);
    await refreshCart();
    router.push("/checkout");
  };

  if (!valid || gone) return <Panel title="We can't find that order">Check your orders in your account, or start again from your basket.<Links /></Panel>;
  if (authStatus !== "ready") return <div className="h-40 rounded-store bg-surface-muted" aria-hidden />;
  if (!customer) {
    return (
      <Panel title="Sign in to see your order">
        <ButtonLink href={`/login?next=${encodeURIComponent(`/checkout/return?order=${orderId}`)}`} className="mt-4">Sign in</ButtonLink>
      </Panel>
    );
  }

  if (outcome === "licence_ready") {
    return (
      <Panel title="Your licence is ready" tone="success">
        Order {order!.orderNumber} is paid ({formatPrice(order!.totalCents)}). Your licence key is in your account.
        <div className="mt-4"><ButtonLink href="/account/orders">View my licences</ButtonLink></div>
      </Panel>
    );
  }
  if (outcome === "preparing") {
    return <Panel title="Payment received" tone="success" live>Thank you. Our team checks each order before the licence is released, so this can take a little while. We&rsquo;ll email you as soon as it&rsquo;s ready, and you can leave this page: your order is in your account.<Links /></Panel>;
  }
  if (outcome === "fulfilment_problem") {
    return (
      <Panel title="Payment received, licence delayed" tone="warning">
        Order {order!.orderNumber} is paid, but we hit a problem assigning your licence. You have not lost anything: we&rsquo;ll sort it out and email you. You can check your orders at any time.
        <Links />
      </Panel>
    );
  }
  if (captureError) {
    return (
      <Panel title="The payment didn't go through" tone="error">
        {captureError}
        <div className="mt-4 flex flex-wrap gap-3">
          <Button type="button" onClick={() => void tryAgain()} disabled={retrying}>{retrying ? "Restoring your basket…" : "Try again"}</Button>
          <ButtonLink href="/products" variant="outline">Keep shopping</ButtonLink>
        </div>
      </Panel>
    );
  }
  if (outcome === "payment_failed") {
    return (
      <Panel title="The payment didn't go through" tone="error">
        Nothing was charged. You can put your items back in the basket and try again.
        <div className="mt-4 flex flex-wrap gap-3">
          <Button type="button" onClick={() => void tryAgain()} disabled={retrying}>{retrying ? "Restoring your basket…" : "Try again"}</Button>
          <ButtonLink href="/products" variant="outline">Keep shopping</ButtonLink>
        </div>
      </Panel>
    );
  }
  if (timedOut) {
    return (
      <Panel title="Still waiting for the payment" tone="warning">
        The payment provider hasn&rsquo;t confirmed your payment yet. You don&rsquo;t need to stay on this page: we&rsquo;ll email you once it&rsquo;s confirmed, and the order will appear in your account. If you were charged and don&rsquo;t hear from us, contact support with your order number{order ? ` (${order.orderNumber})` : ""}.
        <Links />
      </Panel>
    );
  }
  return <Panel title="Confirming your payment…" live>This usually takes a few seconds. Please don&rsquo;t close this page.</Panel>;
}

function Links() {
  return (
    <div className="mt-4 flex flex-wrap gap-3">
      <ButtonLink href="/account/orders" variant="outline">My orders</ButtonLink>
      <ButtonLink href="/products" variant="outline">Keep shopping</ButtonLink>
    </div>
  );
}

function Panel({ title, tone, live, children }: { title: string; tone?: "success" | "warning" | "error"; live?: boolean; children?: React.ReactNode }) {
  const border = tone === "success" ? "border-success/40" : tone === "error" ? "border-danger/40" : tone === "warning" ? "border-warning/40" : "border-line";
  return (
    <section role={live ? "status" : undefined} aria-live={live ? "polite" : undefined} className={`rounded-store border ${border} bg-surface px-6 py-8`}>
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <div className="mt-2 text-sm text-fg-muted">{children}</div>
    </section>
  );
}
