import { Suspense } from "react";
import { NewTicketForm } from "@/components/support/SupportViews";

export const metadata = { title: "New support request" };

export default function NewSupportPage() {
  return (
    <Suspense fallback={<p className="text-sm text-fg-muted">Loading…</p>}>
      <NewTicketForm />
    </Suspense>
  );
}
