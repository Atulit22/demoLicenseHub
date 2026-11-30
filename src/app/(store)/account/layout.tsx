import type { ReactNode } from "react";
import { AccountShell } from "@/components/auth/AccountShell";
import { PageHeader } from "@/components/layout/PageHeader";

// A title template, so the sub-pages (orders, addresses, support) keep the " · Tresbizz" suffix the rest of the site has (audit U12).
export const metadata = { title: { default: "Your account", template: "%s · Tresbizz" }, robots: { index: false } };

export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <div className="store-container">
      <PageHeader title="Your account" />
      <AccountShell>{children}</AccountShell>
    </div>
  );
}
