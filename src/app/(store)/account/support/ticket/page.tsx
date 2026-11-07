import { Suspense } from "react";
import { TicketThreadRoute } from "@/components/support/SupportViews";

export const metadata = { title: "Support request" };

export default function SupportTicketPage() {
  return (
    <Suspense fallback={<p className="text-sm text-fg-muted">Loading…</p>}>
      <TicketThreadRoute />
    </Suspense>
  );
}
