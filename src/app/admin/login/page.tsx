import { Suspense } from "react";
import { redirect } from "next/navigation";
import { KeyRound } from "lucide-react";
import { AdminLoginForm } from "@/components/admin/AdminLoginForm";
import { safeNext } from "@/lib/auth/client";
import { site } from "@/lib/site";
import { getAdminPageContext } from "@/server/admin/pageAuth";

export const metadata = { title: "Administrator sign in" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function AdminLoginPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main className="grid min-h-screen place-items-center bg-surface-muted px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <span className="relative grid size-10 place-items-center overflow-hidden rounded-store-sm bg-tb-channel text-white" aria-hidden>
            <KeyRound className="size-5" />
            <span className="header-gradient-bg absolute inset-x-0 bottom-0 h-[3px]" />
          </span>
          <div className="leading-tight">
            <p className="text-lg font-bold tracking-tight">
              {site.brand.slice(0, 4)}
              <span className="header-gradient-text">{site.brand.slice(4)}</span>
            </p>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-muted">Administration</p>
          </div>
        </div>
        <div className="rounded-store border border-line bg-surface p-6">
          <h1 className="text-lg font-semibold tracking-tight">Administrator sign in</h1>
          <p className="mt-1 text-[13px] text-fg-muted">For LicenseHub staff. Customer accounts cannot sign in here, and there is no registration: administrator accounts are created by invitation from a super administrator.</p>
          <div className="mt-5">
            <Suspense fallback={<p className="text-sm text-fg-muted" role="status">Loading…</p>}>
              <Form searchParams={searchParams} />
            </Suspense>
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-fg-muted">Administrator sessions end after 30 minutes without activity.</p>
      </div>
    </main>
  );
}

async function Form({ searchParams }: { searchParams: SearchParams }) {
  const raw = (await searchParams).next;
  // Only same-site paths inside /admin are accepted as a destination, so a crafted link cannot send anyone elsewhere.
  const candidate = safeNext(typeof raw === "string" ? raw : null, "/admin");
  const next = candidate === "/admin" || candidate.startsWith("/admin/") ? candidate : "/admin";
  if (await getAdminPageContext()) redirect(next);
  return <AdminLoginForm next={next} />;
}
