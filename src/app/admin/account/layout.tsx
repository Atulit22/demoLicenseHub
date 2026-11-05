import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { navFor } from "@/lib/admin/nav";
import { loadConfig } from "@/server/commerce/config";
import { getAdminPageContext } from "@/server/admin/pageAuth";

// "My account" lives outside the console layout on purpose: where two-step verification is required, the console sends an
// administrator who has not enrolled HERE, and this page must stay reachable (a layout that redirected away from itself would loop).
// It is still a signed-in page: the session is validated against the database, and the APIs behind it check it again.
export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="grid min-h-screen place-items-center bg-surface-muted text-sm text-fg-muted" role="status">Loading…</div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: ReactNode }) {
  const ctx = await getAdminPageContext();
  if (!ctx) redirect("/admin/login");
  const mfaGate = loadConfig(process.env).adminMfaRequired && !ctx.me.mfaEnabled;
  return (
    <AdminFrame user={{ name: ctx.me.name, email: ctx.me.email, role: ctx.me.role }} groups={mfaGate ? [] : navFor(ctx.permissions)} environment={process.env.NODE_ENV ?? "unknown"} commerceEnabled={loadConfig(process.env).enabled}>
      {children}
    </AdminFrame>
  );
}
