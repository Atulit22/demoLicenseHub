import type { ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { site } from "@/lib/site";

/** The plain page around the public administrator forms (forgot password, reset password, accept invitation). Same look as sign-in. */
export function AuthShell({ title, intro, children, footer }: { title: string; intro: ReactNode; children: ReactNode; footer?: ReactNode }) {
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
          <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-[13px] text-fg-muted">{intro}</p>
          <div className="mt-5">{children}</div>
        </div>
        {footer && <p className="mt-4 text-center text-xs text-fg-muted">{footer}</p>}
      </div>
    </main>
  );
}
