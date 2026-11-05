import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { navFor } from "@/lib/admin/nav";
import { loadConfig } from "@/server/commerce/config";
import { getAdminPageContext } from "@/server/admin/pageAuth";

// Every page under /admin except sign-in. The session is validated against the database here AND again by each page's
// own permission check; src/proxy.ts only turns away requests that carry no administrator cookie at all.
export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="grid min-h-screen place-items-center bg-surface-muted text-sm text-fg-muted" role="status">Loading administration…</div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: ReactNode }) {
  const ctx = await getAdminPageContext();
  if (!ctx) redirect("/admin/login");
  const config = loadConfig(process.env);
  // Where two-step verification is required, an administrator who has not enrolled sees nothing but their account page until they do.
  // (The APIs refuse them too, with 403 mfa_required: this redirect is only the friendly half.)
  if (config.adminMfaRequired && !ctx.me.mfaEnabled) redirect("/admin/account");
  const commerceEnabled = config.enabled;
  return (
    <AdminFrame user={{ name: ctx.me.name, email: ctx.me.email, role: ctx.me.role }} groups={navFor(ctx.permissions)} environment={process.env.NODE_ENV ?? "unknown"} commerceEnabled={commerceEnabled}>
      {children}
    </AdminFrame>
  );
}
