import type { ReactNode } from "react";
import { AccountShell } from "@/components/auth/AccountShell";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Your account", robots: { index: false } };

export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <div className="store-container">
      <PageHeader title="Your account" />
      <AccountShell>{children}</AccountShell>
    </div>
  );
}
